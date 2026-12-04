import type { ClientState } from '../../../shared/types.ts';
import { Garland } from '../ui/Garland.tsx';
import { Rule } from '../ui/ornaments.tsx';

/** Waiting together: everyone who has signed in hangs as an ornament. */
export function Lobby({ state }: { state: ClientState }) {
  const me = state.me!;
  return (
    <main className="lobby">
      <Garland people={state.people} size={52} highlightId={me.id} />
      <section className="lobby-count">
        <p className="numeral gilt lobby-number" key={state.people.length}>
          {state.people.length}
        </p>
        <p className="label">位已到场</p>
        <Rule className="lobby-rule" />
        <p className="quiet">{me.excluded ? '你暂时不在这次的名单里' : '人到齐后，为每个人匹配一位守护天使'}</p>
      </section>
    </main>
  );
}
