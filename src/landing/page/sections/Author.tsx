// The author of the project and where to find him and the code.

import { Btn } from '../../../console/ui/Btn/Btn.tsx';
import { GithubMark, Glyph, REPOSITORY } from '../blocks.tsx';

export function Author() {
  return (
    <section className="lp-sec" id="author">
      <div className="lp-wrap lp-author">
        <div className="lp-author-t">
          <span className="lp-kicker">Author</span>
          <h2 className="lp-h2">Vladimir Afanasev</h2>
          <p className="lp-lead">Full-stack engineer. Balabash is a personal project: designed, built and operated by one person on a private server; part of the code is written by its own engineer agent.</p>
        </div>
        <div className="lp-ctas">
          <Btn
            href="https://loysagienn.com/"
            label={
              <>
                <span>loysagienn.com</span>
                <Glyph name="arrow-up-right" />
              </>
            }
          />
          <Btn
            className="lp-gh"
            href={REPOSITORY}
            label={
              <>
                <GithubMark />
                <span>Open source · MIT</span>
              </>
            }
          />
        </div>
      </div>
    </section>
  );
}
