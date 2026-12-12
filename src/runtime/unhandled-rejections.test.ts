import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRejectionReporter, rejectionText } from './unhandled-rejections.ts';

// The reporter over a list instead of the log, with the console kept quiet.
function reporter(now: () => number = () => 0): { report: (reason: unknown) => void; journaled: string[] } {
  const journaled: string[] = [];
  const report = createRejectionReporter(async error => {
    journaled.push(error);
  }, now);

  return {
    journaled,
    report: reason => {
      const { error } = console;

      console.error = () => {};

      try {
        report(reason);
      } finally {
        console.error = error;
      }
    },
  };
}

test('a rejected error is journaled with its message first, its stack and its own fields', () => {
  const { report, journaled } = reporter();

  report(Object.assign(new Error('aborted'), { code: 'ECONNRESET' }));

  assert.equal(journaled.length, 1);
  assert.equal(journaled[0]?.split('\n')[0], 'Unhandled promise rejection: Error: aborted');
  assert.match(journaled[0] ?? '', /unhandled-rejections\.test\.ts/);
  assert.match(journaled[0] ?? '', /code: 'ECONNRESET'/);
});

test('a rejection that is not an error is journaled as it is', () => {
  const { report, journaled } = reporter();

  report('a word');
  report({ status: 503 });
  report(undefined);

  assert.deepEqual(journaled, ['Unhandled promise rejection: a word', 'Unhandled promise rejection: { status: 503 }', 'Unhandled promise rejection: undefined']);
});

test('the token of a Telegram bot does not reach the log', () => {
  const text = rejectionText(new Error("request to https://api.telegram.org/bot1234567890:AAH5kq_0aBcDeFgHiJkLmNoPqRsTuVwXyZ12/getUpdates failed"));

  assert.match(text, /api\.telegram\.org\/bot<telegram bot token>\/getUpdates/);
  assert.doesNotMatch(text, /AAH5kq/);
});

test('a long text is cut to the size of an event', () => {
  const { report, journaled } = reporter();

  report('x'.repeat(10_000));

  assert.equal(journaled[0]?.length, 2000);
});

test('a rejection that repeats is journaled five times a minute, and the next event names the ones left out', () => {
  let at = 1_000;
  const { report, journaled } = reporter(() => at);

  for (let index = 0; index < 8; index += 1) {
    report(new Error(`tick ${index}`));
  }

  assert.equal(journaled.length, 5);

  at += 60_000;
  report(new Error('later'));

  assert.equal(journaled.length, 6);
  assert.equal(journaled[5]?.split('\n')[0], 'Unhandled promise rejection (3 more before it were not journaled): Error: later');

  report(new Error('after'));

  assert.equal(journaled[6]?.split('\n')[0], 'Unhandled promise rejection: Error: after');
});

test('a failure to journal is not a rejection of its own', async () => {
  const unheard: unknown[] = [];
  const listen = (reason: unknown) => unheard.push(reason);
  const { error } = console;

  process.on('unhandledRejection', listen);
  console.error = () => {};

  try {
    createRejectionReporter(async () => {
      throw new Error('the log is unreachable');
    })(new Error('aborted'));

    await new Promise(resolve => setTimeout(resolve, 20));
  } finally {
    console.error = error;
    process.off('unhandledRejection', listen);
  }

  assert.deepEqual(unheard, []);
});
