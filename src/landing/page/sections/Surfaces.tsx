// Surfaces: the three interfaces over one workspace — the web console
// (three of its screens), a Telegram forum group (a schematic sketch in
// the system's tokens) and the Claude app.

import type { CSSProperties } from 'react';
import { Glyph, Shot, SUPERVISOR } from '../blocks.tsx';

// The identity color of the supervisor's name in the sketch: the color of
// its avatar.
const SUPERVISOR_COLOR = { '--id-c': 'var(--id-5)' } as CSSProperties;

export function Surfaces() {
  return (
    <section className="lp-sec" id="surfaces">
      <div className="lp-wrap">
        <div className="lp-sec-head">
          <span className="lp-kicker">Surfaces</span>
          <h2 className="lp-h2">Interfaces</h2>
          <p className="lp-lead">The web console, a Telegram forum group and the Claude app show the same workspace and the same threads.</p>
        </div>
        <div className="lp-surf">
          <div className="lp-surf-row">
            <div className="lp-surf-txt">
              <Glyph name="monitor" />
              <h3 className="lp-h3">Web console</h3>
              <p className="lp-p">Every thread live — the stream, tool calls, files and the agent's state. The agent catalog, projects and files, mini-apps, the schedule and its runs, connections, plan limits of the Claude and Codex accounts, the system journal. Sign-in by a one-time code, no passwords; installs on a phone's home screen.</p>
            </div>
            <div className="lp-gallery">
              <Shot name="files" width={1440} height={900} label="Files: a project folder with agent captions on every file and a Markdown preview" caption="Files — every file captioned by the indexer, Markdown edited in place" />
              <Shot name="project" width={1440} height={720} label="A project page: its threads with summaries and its folder with AGENTS.md, inbox and journal pinned" caption="Projects — threads, files, the pinned entry, inbox and journal" />
              <Shot name="system" width={1440} height={720} label="System: the machine's readings, the Balabash process and the history of restarts with their migrations" caption="System — the machine, the process, restarts and migrations" />
            </div>
          </div>
          <div className="lp-surf-row">
            <div className="lp-surf-txt">
              <Glyph name="send" />
              <h3 className="lp-h3">Telegram forum group</h3>
              <p className="lp-p">A group with Topics is a workspace. The supervisor answers in General; every agent it starts gets a topic, where you talk to the specialist directly. When the work ends, the topic is renamed after it, closed with a summary and the result files, and stays as the archive. Every member of the group is a user of the workspace.</p>
            </div>
            <div className="lp-tg" role="img" aria-label="Schematic of a Telegram forum group: topics on the left, the supervisor answering in General on the right">
              <div className="lp-tg-side">
                <div className="lp-tg-head">
                  <span className="av" data-size="sm" data-id="5">
                    B
                  </span>
                  <span>
                    Balabash<span className="lp-tg-sub">forum · 3 members</span>
                  </span>
                </div>
                <div className="lp-tg-topic" aria-current="true">
                  <Glyph name="message-circle" />
                  <span>General</span>
                </div>
                <div className="lp-tg-topic">
                  <Glyph name="message-circle" />
                  <span>Spot forecast app</span>
                </div>
                <div className="lp-tg-topic">
                  <Glyph name="message-circle" />
                  <span>Flights to Lisbon</span>
                </div>
                <div className="lp-tg-topic">
                  <Glyph name="lock" />
                  <span>Inbox digest</span>
                  <span className="lp-tg-done">closed</span>
                </div>
                <div className="lp-tg-topic">
                  <Glyph name="lock" />
                  <span>Invoice export</span>
                  <span className="lp-tg-done">closed</span>
                </div>
              </div>
              <div className="lp-tg-chat">
                <div className="lp-tg-feed">
                  <div className="lp-tg-msg" data-you="">
                    Find flights to Lisbon for the first week of March, under €300.
                  </div>
                  <div className="lp-tg-msg" style={SUPERVISOR_COLOR}>
                    <b>{SUPERVISOR}</b>On it — I've asked the manager to search. Follow along in “Flights to Lisbon”.
                  </div>
                  <div className="lp-tg-sys">Topic “Flights to Lisbon” created · manager</div>
                  <div className="lp-tg-msg" style={SUPERVISOR_COLOR}>
                    <b>{SUPERVISOR}</b>“Inbox digest” is done: 14 threads triaged, summary and file attached in its topic.
                  </div>
                </div>
                <div className="lp-tg-in">Message</div>
              </div>
            </div>
          </div>
          <div className="lp-band-i">
            <Glyph name="smartphone" />
            <div>
              <h3 className="lp-h3">Claude app</h3>
              <p className="lp-p">Every thread of a Claude-based agent is mirrored as a remote-control session of the operator's Claude app: the agent's live stream, the Stop button, messages from your phone.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
