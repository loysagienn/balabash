// The landing page (balabash.app): rendered at build time into
// static HTML (page/render.tsx) — what a reader without scripts, a search
// engine and the verification of the OAuth branding read. Markup only: no
// state, no effects, no handlers. The sections follow the design
// (design/landing, Main.dc.html) top to bottom; the console screens among
// them are pictures the build takes of the console itself (Screen.tsx).

import { Agents } from './sections/Agents.tsx';
import { Architecture } from './sections/Architecture.tsx';
import { Author } from './sections/Author.tsx';
import { Capabilities } from './sections/Capabilities.tsx';
import { Footer } from './sections/Footer.tsx';
import { Header } from './sections/Header.tsx';
import { Hero } from './sections/Hero.tsx';
import { How } from './sections/How.tsx';
import { MiniApps } from './sections/MiniApps.tsx';
import { Schedule } from './sections/Schedule.tsx';
import { Security } from './sections/Security.tsx';
import { SelfHost } from './sections/SelfHost.tsx';
import { Surfaces } from './sections/Surfaces.tsx';
import './landing.css';

// .lp is the container the page's layout answers to (container queries by
// its width), .lp-in holds the page's own scale.
export function Page() {
  return (
    <div className="lp">
      <div className="lp-in">
        <Header />
        <Hero />
        <How />
        <Agents />
        <Capabilities />
        <MiniApps />
        <Schedule />
        <Surfaces />
        <Architecture />
        <Security />
        <SelfHost />
        <Author />
        <Footer />
      </div>
    </div>
  );
}
