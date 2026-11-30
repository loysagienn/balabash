// How it works: the three steps of a delegated task beside a running
// engineer thread.

import { Shot } from '../blocks.tsx';

const STEPS = [
  {
    title: 'Request in the main thread',
    text: 'The supervisor answers directly, operates tools itself, or decides the job deserves a specialist and starts one with a brief.',
  },
  {
    title: 'A child thread for the specialist',
    text: 'In the console it is a live thread — the stream, every tool call, plans, files, context use. In Telegram it is a forum topic. You talk to the specialist there directly.',
  },
  {
    title: 'Completion and report',
    text: 'The parent gets the summary and the result files, never the inner work. The topic is renamed after the work, closed and kept as the archive.',
  },
];

export function How() {
  return (
    <section className="lp-sec" id="how">
      <div className="lp-wrap">
        <div className="lp-sec-head">
          <span className="lp-kicker">How it works</span>
          <h2 className="lp-h2">How tasks are delegated</h2>
          <p className="lp-lead">Each delegated task runs in a separate thread with its own context. The user can follow it, write into it, stop or cancel it.</p>
        </div>
        <div className="lp-how">
          <div className="lp-steps">
            {STEPS.map((step, index) => (
              <div className="lp-step" key={step.title}>
                <span className="lp-step-n">{index + 1}</span>
                <div className="lp-step-b">
                  <h3 className="lp-h3">{step.title}</h3>
                  <p className="lp-p">{step.text}</p>
                </div>
              </div>
            ))}
          </div>
          <Shot className="lp-fig" name="thread" width={1440} height={886} label="A running engineer thread in the console: a child thread of the architect with its summary, the plan, the operator's reply, a running command and the controls Stop turn, Finish thread, Cancel thread" />
        </div>
      </div>
    </section>
  );
}
