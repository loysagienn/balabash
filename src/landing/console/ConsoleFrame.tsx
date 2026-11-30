// A console frame: the console itself — its stage, shell and screen, the
// components of src/console — over a store of its own, filled with demo
// data and connected to nothing. The data goes in the way the console
// takes it from the server: the session's `me`, a snapshot, the events of
// a feed — as the store's own actions; what a screen reads from the second
// data layer is put into the frame's query cache. The frame is a box of
// the size of the window the console is drawn for; the build photographs
// it (frames/frames.tsx, build/landing.js) and the page shows the pictures.

import { useState } from 'react';
import type { CSSProperties } from 'react';
import { Provider } from 'react-redux';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import type { MeResponse, SnapshotResponse } from '../../api/contract.ts';
import type { Event } from '../../core/contract.ts';
import { Stage } from '../../console/app/stage/Stage.tsx';
import { ApiProvider } from '../../console/lib/api/context.tsx';
import type { AppRoute } from '../../console/lib/router/routes.ts';
import { createStore } from '../../console/store/index.ts';
import type { Action, AppStore } from '../../console/store/index.ts';
import { eventAction } from '../../console/store/events.ts';
import { sessionCheckDone } from '../../console/store/session/actions.ts';
import { snapshotLoadDone, streamOpened } from '../../console/store/stream/actions.ts';
import { createSilentApi } from './silent-api.ts';
import './ConsoleFrame.css';

export type ConsoleDemo = {
  route: AppRoute;
  me: MeResponse;
  snapshot: SnapshotResponse;
  // The tail after the snapshot, in seq order: the feed of a thread.
  events?: Event[];
  // What else the store would have been told by now, after the events: the
  // answers of calls the screen makes when it opens (a loaded page of a
  // feed, a thread found by id), as the actions their handlers dispatch.
  actions?: Action[];
  // The second data layer, by query key.
  queries?: Array<{ key: readonly unknown[]; data: unknown }>;
};

// The second data layer of a frame is offline: a query shows what was put
// into its cache and a read it would start — on mount, by its timer —
// waits instead of spinning over a call that never answers.
onlineManager.setOnline(false);

type Console = { store: AppStore; queryClient: QueryClient; api: ReturnType<typeof createSilentApi> };

function createConsole(demo: ConsoleDemo): Console {
  const api = createSilentApi();
  const store = createStore({ api, initialRoute: demo.route, back: () => null });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });

  for (const { key, data } of demo.queries ?? []) {
    queryClient.setQueryData(key, data);
  }

  store.dispatch(sessionCheckDone(demo.me));
  store.dispatch(snapshotLoadDone(demo.snapshot));
  store.dispatch(streamOpened());

  for (const event of demo.events ?? []) {
    store.dispatch(eventAction(event));
  }

  for (const action of demo.actions ?? []) {
    store.dispatch(action);
  }

  return { store, queryClient, api };
}

type Props = {
  demo: () => ConsoleDemo;
  // The window the console is drawn for, in CSS pixels.
  width: number;
  height: number;
};

export function ConsoleFrame({ demo, width, height }: Props) {
  const [made] = useState(() => createConsole(demo()));
  const style: CSSProperties = { width, height };

  return (
    <div className="cf" style={style} inert>
      <Provider store={made.store}>
        <QueryClientProvider client={made.queryClient}>
          <ApiProvider api={made.api}>
            <Stage />
          </ApiProvider>
        </QueryClientProvider>
      </Provider>
    </div>
  );
}
