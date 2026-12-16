// Ports expose describe and run_program with JSON schemas. Programs have
// their own positional call(name, input) helper. Reserve its name for
// catalog guides and grants, without advertising it as a tool.

import { z } from 'zod';
import { Account, JsonValue } from './types.ts';

export const PORT_ACTION_NAMES = ['describe', 'run_program'] as const;
export const ACTION_NAMES = [...PORT_ACTION_NAMES, 'call'] as const;
export type PortActionName = (typeof PORT_ACTION_NAMES)[number];
export type ActionName = (typeof ACTION_NAMES)[number];

export type ActionDefinition = {
  name: PortActionName;
  description: string;
  input: z.ZodObject;
  output: z.ZodType;
};

const accounts = z.array(Account).describe("Accounts of the node's connection; empty when it needs none.");

export const describeOutput = z.union([
  z.strictObject({
    kind: z.literal('node'),
    name: z.string().describe('Full name; empty for the root.'),
    summary: z.string(),
    guide: z.array(z.string()).describe('The recipes of the node that you can follow.'),
    accounts,
    children: z.array(
      z.strictObject({
        kind: z.enum(['node', 'capability']),
        name: z.string().describe('Full name.'),
        summary: z.string(),
      }),
    ),
  }),
  z.strictObject({
    kind: z.literal('capability'),
    name: z.string().describe('Full name.'),
    description: z.string(),
    signature: z.string().describe('Input and output types in TypeScript notation.'),
    types: z.array(z.string()).describe('Definitions of the named types the signature uses.'),
    accounts,
  }),
]);

export type DescribeValue = z.infer<typeof describeOutput>;

export const MAX_RUN_PROGRAM_SECONDS = 600;

export const ACTIONS: Record<PortActionName, ActionDefinition> = {
  describe: {
    name: 'describe',
    description:
      'Describe a vertex of the catalog. A node gives its guide and one line per child; a capability gives its full description and signature. Omit `name` for the root.',
    input: z.strictObject({
      name: z.string().describe('Full name of a node or a capability.').optional(),
    }),
    output: describeOutput,
  },
  run_program: {
    name: 'run_program',
    description:
      'Run a program: JavaScript that calls capabilities and returns one result. `code` is the body of an async function with only `call(name, input)`, `describe(name)` and `console` in scope; a failed call throws a CapabilityError. Intermediate values and console output stay with the run: the returned JSON value is all you get. With nothing to return, end with `return null`.',
    input: z.strictObject({
      code: z.string(),
      timeoutSeconds: z.int().min(1).max(MAX_RUN_PROGRAM_SECONDS).default(120),
    }),
    output: JsonValue,
  },
};
