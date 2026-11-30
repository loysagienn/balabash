// Schedule: a sketch of the task list — drawn with the console's blocks,
// not a screen of the console — beside the points on triggers, task types
// and the run history.

import '../../../console/ui/Obj/Obj.css';
import { Status } from '../../../console/ui/Status/Status.tsx';
import { Code, Count, Tag } from '../../../console/ui/atoms/atoms.tsx';
import { Glyph } from '../blocks.tsx';
import { Points } from './Points.tsx';
import type { Point } from './Points.tsx';

type Task = {
  name: string;
  kind: 'program' | 'note';
  cron?: string;
  trigger: string;
  // The last run: how it ended and when; none — the task has not run yet.
  last?: { state: 'done' | 'err'; label: string };
  next: string;
};

const TASKS: Task[] = [
  { name: 'Morning digest', kind: 'program', cron: '0 9 * * 1-5', trigger: 'weekdays at 9:00', last: { state: 'done', label: '9:00' }, next: 'tomorrow, 9:00' },
  { name: 'Mail triage', kind: 'program', cron: '*/30 * * * *', trigger: 'every 30 minutes', last: { state: 'done', label: '16:30' }, next: '17:00' },
  { name: 'Project inbox review', kind: 'note', cron: '0 23 * * *', trigger: 'daily at 23:00', last: { state: 'done', label: 'yesterday' }, next: '23:00' },
  { name: 'Weekly ads report', kind: 'program', cron: '0 10 * * 1', trigger: 'Mondays at 10:00', last: { state: 'err', label: 'error · Mon' }, next: 'Mon, 10:00' },
  { name: 'Renew the domain', kind: 'note', trigger: 'once · not before Dec 3, 10:00', next: 'Dec 3, 10:00' },
  { name: 'Rebuild the reading list', kind: 'program', trigger: 'no trigger · run by hand', last: { state: 'done', label: 'Nov 20' }, next: '—' },
];

const POINTS: Point[] = [
  {
    icon: 'calendar-clock',
    title: 'Triggers',
    text: 'Recurring on cron, one-shot — “not before” a moment, consumed when it fires — or no trigger at all, run by hand.',
  },
  {
    icon: 'code',
    title: 'Task types',
    text: 'A note is delivered to the supervisor in the main thread, who acts on it. A program is JavaScript stored in the task that calls the same capabilities the agents use — no model in the loop.',
  },
  {
    icon: 'scroll-text',
    title: 'Run history',
    text: (
      <>
        Each run keeps its outcome and console output. A returned value reaches the supervisor; returning <Code>null</Code> keeps a successful run silent.
      </>
    ),
  },
];

// A row of the sketch: the task's object icon (the .obj block, tinted when
// the last run failed), its name and trigger, the last run (the .st block:
// a task that has not run yet has a label and no icon) and the next one.
function TaskRow({ task }: { task: Task }) {
  return (
    <div className="lp-sched-r">
      <span className="obj" data-size="sm" data-state={task.last?.state === 'err' ? 'err' : undefined}>
        <Glyph name={task.kind === 'program' ? 'file-code' : 'message-square-text'} />
      </span>
      <div className="lp-sched-m">
        <b>{task.name}</b>
        <span>
          <Tag>{task.kind}</Tag>
          {task.cron ? <Code>{task.cron}</Code> : null}
          {task.trigger}
        </span>
      </div>
      {task.last ? (
        <Status state={task.last.state} label={task.last.label} />
      ) : (
        <span className="st" data-state="off">
          not run yet
        </span>
      )}
      <span className="lp-sched-next">{task.next}</span>
    </div>
  );
}

export function Schedule() {
  return (
    <section className="lp-sec" id="schedule">
      <div className="lp-wrap">
        <div className="lp-sec-head">
          <span className="lp-kicker">Schedule</span>
          <h2 className="lp-h2">Recurring, one-shot and manual tasks</h2>
          <p className="lp-lead">A persistent registry of named tasks. Agents create and edit them on request; the console lists every task and its run history.</p>
        </div>
        <div className="lp-feat" data-flip="">
          <div className="lp-sched" role="img" aria-label="Schedule sketch: six tasks with their kind (program or note), trigger, last run and next run, and the last run of Morning digest with its returned value">
            <div className="lp-sched-h">
              <span className="lp-h3">Tasks</span>
              <Count>{TASKS.length}</Count>
              <span className="lp-sched-h-end">next · Europe/Berlin</span>
            </div>
            {TASKS.map(task => (
              <TaskRow task={task} key={task.name} />
            ))}
            <div className="lp-sched-run">
              <span className="lp-dia-lbl">last run · Morning digest · 09:00 · succeeded</span>
              <span className="lp-sched-ret">
                <span className="p">returned</span> “7 unread threads, 2 need a reply — summary below.”
              </span>
            </div>
          </div>
          <Points points={POINTS} />
        </div>
      </div>
    </section>
  );
}
