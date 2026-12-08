import { useEffect, useState } from 'react';
import type { ClientState } from '../../../shared/types.ts';
import { post } from '../lib/api.ts';
import { useLive } from '../lib/live.ts';
import { Star } from '../ui/ornaments.tsx';
import { Lobby } from './Lobby.tsx';
import { Mission } from './Mission.tsx';
import { Awards, Ceremony, Outsider } from './Show.tsx';
import { Welcome } from './Welcome.tsx';

export function Home() {
  const [stream, setStream] = useState(false);
  const { data: state, error, refresh } = useLive<ClientState>('/api/state', { stream });
  const signedIn = Boolean(state?.me);

  useEffect(() => setStream(signedIn), [signedIn]);

  if (!state) {
    return (
      <main className="center-screen">
        {error ? <p className="quiet">连接不上服务器，请稍后刷新</p> : <Star className="spinner" size={22} />}
      </main>
    );
  }

  if (!state.me) return <Welcome login={state.login} onSignedIn={refresh} />;

  return (
    <>
      <MemberView state={state} refresh={refresh} />
      <Footer state={state} refresh={refresh} />
    </>
  );
}

export function MemberView({ state, refresh }: { state: ClientState; refresh: () => Promise<void> }) {
  switch (state.phase) {
    case 'lobby':
      return <Lobby state={state} />;
    case 'mission':
      return state.mission ? <Mission key={state.mission.envelopeId} state={state} refresh={refresh} /> : <Outsider />;
    case 'ceremony':
      return <Ceremony state={state} />;
    case 'awards':
      return <Awards state={state} refresh={refresh} />;
  }
}

/** Barely-there footer: who you are, the way out, and the control room for the host. */
function Footer({ state, refresh }: { state: ClientState; refresh: () => Promise<void> }) {
  const me = state.me!;
  const signOut = async () => {
    await post('/api/auth/logout').catch(() => {});
    await refresh();
  };
  return (
    <footer className="footer">
      <span>{me.name}</span>
      <i />
      <button onClick={signOut}>退出</button>
      {me.admin && (
        <>
          <i />
          <a href="/admin">后台</a>
        </>
      )}
    </footer>
  );
}
