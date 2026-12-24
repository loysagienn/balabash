// A catalog call stores its JSON value or CapabilityError. Provider-specific
// additions (schemas, file content and previews) live only in the model view.
import type {
  Caller,
  ConnectionsPort,
  DescribeValue,
  Grant,
  CapabilityErrorValue,
  JsonObject,
  JsonValue,
  ProgramRun,
} from '../catalog/index.ts';
import { describe, invokeCapability, runProgram, toCapabilityError } from '../catalog/index.ts';
import { appendEvent } from '../core/append.ts';

type Call = {
  caller: Caller;
  callId: string;
  name: string;
  input: JsonValue;
};

async function journalCall<T extends JsonValue>(
  call: Call,
  invoke: () => Promise<T>,
  runDetails?: () => JsonObject,
): Promise<{ value: T; seq: bigint } | { error: CapabilityErrorValue; seq: bigint }> {
  const { caller } = call;
  const event = {
    workspaceId: caller.workspaceId,
    threadId: caller.threadId,
    actor: 'agent' as const,
    agentName: caller.agentName,
  };
  const ids = { callId: call.callId, functionName: call.name };
  await appendEvent({ ...event, type: 'tool.call.started', payload: { ...ids, input: call.input } });

  let value: T;
  try {
    value = await invoke();
  } catch (error) {
    const failure = toCapabilityError(error).toValue();
    const result = await appendEvent({
      ...event,
      type: 'tool.call.failed',
      payload: { ...ids, error: failure, ...runDetails?.() },
    });
    if (!result.written) throw new Error('The log did not record the failure of ' + call.name);
    return { error: failure, seq: result.event.seq };
  }

  const result = await appendEvent({
    ...event,
    type: 'tool.call.completed',
    payload: { ...ids, value, ...runDetails?.() },
  });
  if (!result.written) throw new Error('The log did not record the result of ' + call.name);
  return { value, seq: result.event.seq };
}

// Code and outcome already live in the input and result of run_program. The
// calls a program makes leave no events of their own: the run is the record.
function runDetails(run: ProgramRun): JsonObject {
  return {
    run: {
      id: run.id,
      startedAt: run.startedAt.toISOString(),
      endedAt: run.endedAt.toISOString(),
      durationMs: run.durationMs,
      outcome: run.outcome,
      console: run.console,
      consoleTruncated: run.consoleTruncated,
    },
  };
}

// The entry point for direct catalog calls from a port. The port supplies
// decoded arguments; the catalog validates them, including a malformed
// argument string passed through verbatim by a wire adapter.
//
// `signal` is the caller's word that the work the call belongs to was cut (a
// turn stopped, its thread ended). It stops a program: the run ends as
// aborted, the calls it had not started start no more and the ones in flight
// are cancelled with it (src/catalog/program.ts). A capability called
// directly runs to its end — one call in flight finishes, nothing follows it.
export async function dispatchCatalogCall(
  grant: Grant,
  connections: ConnectionsPort,
  call: Pick<Call, 'callId' | 'name' | 'input'>,
  signal?: AbortSignal,
) {
  const { callId, name, input } = call;
  let opened: DescribeValue | undefined;
  let run: JsonObject = {};
  const result = await journalCall({ ...call, caller: grant.caller }, async () => {
    if (name === 'describe') {
      opened = await describe(grant, input, { connections });
      return opened;
    }
    if (name === 'run_program') {
      return runProgram(grant, input, {
        connections,
        start: { id: callId, startedAt: new Date() },
        record: outcome => { run = runDetails(outcome); },
        ...(signal ? { signal } : {}),
      });
    }
    return invokeCapability(grant, name, input, { connections });
  }, () => run);

  return { ...result, name, opened };
}
