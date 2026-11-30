// Architecture: the layer diagram — surfaces, the core process, the event
// log, its projections — beside the principles the system is built on.

const PRINCIPLES = [
  {
    title: 'The log is the only source of truth',
    text: 'The threads table is a memoization rebuilt by a plain fold; cascade cancellations write one event per descendant, so replay is deterministic.',
  },
  {
    title: 'Threads form a tree with hard boundaries',
    text: "A thread sees what it authored and what was addressed to it. A parent sees a child's lifecycle and summary, never its inner work — context management is a data invariant, not a prompt convention.",
  },
  {
    title: 'Runs are ephemeral, sessions durable',
    text: 'After a restart every thread with a saved session gets its run back; one without is tombstoned, and its mail goes to the main thread.',
  },
  {
    title: 'Agents are declarations',
    text: 'SDK, prompt, tools and spawn rights in one module. Prompts are assembled from a library of facts — one file per fact, imported, never retold.',
  },
  {
    title: 'Degrade loudly',
    text: 'A failed migration, a bad tool schema or a failing consumer is journaled and skipped; a broken agent declaration fails the boot where the watchdog can roll it back.',
  },
];

function Node({ title, note, accent }: { title: string; note: string; accent?: boolean }) {
  return (
    <div className="lp-node" data-key={accent ? '' : undefined}>
      {title}
      <small>{note}</small>
    </div>
  );
}

function Link({ label }: { label: string }) {
  return (
    <div className="lp-link">
      <span>{label}</span>
    </div>
  );
}

export function Architecture() {
  return (
    <section className="lp-sec" id="architecture">
      <div className="lp-wrap">
        <div className="lp-sec-head">
          <span className="lp-kicker">Architecture</span>
          <h2 className="lp-h2">An append-only event log and its projections</h2>
          <p className="lp-lead">A single Node.js process. Every message, tool call, spawned thread and completed task is an immutable row in PostgreSQL; the threads, the console and each agent's context are folds over it.</p>
        </div>
        <div className="lp-arch">
          <div className="lp-dia" role="img" aria-label="Surfaces feed one core process; agent runs and the capability catalog write through one append point into the PostgreSQL event log; threads, the console and agent transcripts are projections of the log">
            <div className="lp-dia-lbl">surfaces</div>
            <div className="lp-dia-row">
              <Node title="Web console" note="SPA · SSE tail" />
              <Node title="Telegram" note="forum group · topics" />
              <Node title="Claude app" note="remote sessions" />
            </div>
            <Link label="events in" />
            <div className="lp-core">
              <div className="lp-dia-lbl">core process · Node.js</div>
              <div className="lp-dia-row">
                <Node title="Agent runs" note="ephemeral; sessions in the SDK's store" />
                <Node title="Capability catalog" note="integrations, workbench, browser, MCP" />
                <Node title="Append point" note="one transaction, every invariant" accent />
              </div>
            </div>
            <Link label="append" />
            <div className="lp-log">
              <div>
                <b>Event log</b>
                <small>PostgreSQL · append-only · one global sequence</small>
              </div>
              <div className="lp-log-strip" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
                <i />
                <i />
                <i />
                <i />
              </div>
            </div>
            <Link label="fold" />
            <div className="lp-dia-lbl">projections</div>
            <div className="lp-dia-row">
              <Node title="Threads" note="a plain fold, rebuilt on demand" />
              <Node title="Console state" note="snapshot + live tail" />
              <Node title="Agent context" note="what a thread authored or received" />
            </div>
          </div>
          <div className="lp-princ">
            {PRINCIPLES.map(principle => (
              <div className="lp-princ-i" key={principle.title}>
                <h3>{principle.title}</h3>
                <p className="lp-p">{principle.text}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
