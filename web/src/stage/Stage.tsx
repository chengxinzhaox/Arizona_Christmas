import '../styles/stage.css';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StageState } from '../../../shared/types.ts';
import { messageOf, post, rehearsal, withMode } from '../lib/api.ts';
import { useLive } from '../lib/live.ts';
import { useSize, useToast } from '../ui/feedback.tsx';
import { Garland } from '../ui/Garland.tsx';
import { Star } from '../ui/ornaments.tsx';
import { AwardsStage } from './AwardsStage.tsx';
import { CeremonyStage } from './Ceremony.tsx';
import { Crossfade } from './Crossfade.tsx';
import { JoinTag } from './JoinTag.tsx';

/** Team sizes a rehearsal can be switched between. */
const REHEARSAL_SIZES = [14, 24, 36, 48];

export interface StageApi {
  /** Server time in milliseconds, so animations line up with when a step actually began. */
  clock: () => number;
  sending: boolean;
  act: (action: 'next' | 'prev' | 'guess' | 'restart', extra?: Record<string, unknown>) => void;
}

/** The big screen. One key drives the whole show; everything else follows the server. */
export default function Stage() {
  const toast = useToast();
  const { data: stage, error, refresh } = useLive<StageState>(withMode('/api/stage'), { stream: true });

  // Measured once per response, when it arrives.
  const offset = useMemo(() => (stage ? stage.now - Date.now() : 0), [stage]);
  const offsetRef = useRef(0);
  offsetRef.current = offset;

  const busy = useRef(false);
  const [sending, setSending] = useState(false);
  const lastAct = useRef(0);
  const act = useCallback<StageApi['act']>(
    (action, extra) => {
      const now = performance.now();
      // One step per press: ignore a second trigger while the first is still on its way.
      const navigation = (action === 'next' || action === 'prev') && !extra;
      if (busy.current || (navigation && now - lastAct.current < 220)) return;
      busy.current = true;
      setSending(true);
      if (navigation) lastAct.current = now;
      post(withMode('/api/admin/show'), { action, ...extra })
        .then(refresh)
        .catch((failure) => toast(messageOf(failure)))
        .finally(() => {
          busy.current = false;
          setSending(false);
        });
    },
    [refresh, toast],
  );

  const api = useMemo<StageApi>(() => ({ clock: () => Date.now() + offsetRef.current, act, sending }), [act, sending]);

  // Controls appear with the pointer and slip away again.
  const [controls, setControls] = useState(false);
  const hide = useRef(0);
  const wake = useCallback(() => {
    setControls(true);
    window.clearTimeout(hide.current);
    hide.current = window.setTimeout(() => setControls(false), 2600);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('.lightbox')) return;
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target instanceof HTMLElement && event.target.closest('button, a') && [' ', 'Enter'].includes(event.key)) return;
      // Arrow, space, enter and page keys: whatever a keyboard or a presentation clicker sends.
      if (['ArrowRight', 'PageDown', ' ', 'Enter'].includes(event.key)) {
        event.preventDefault();
        act('next');
      } else if (['ArrowLeft', 'PageUp'].includes(event.key)) {
        event.preventDefault();
        act('prev');
      } else if (event.key === 'f' || event.key === 'F') {
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(hide.current);
    };
  }, [act, toggleFullscreen]);

  // The big screen is the host's alone. The server already turns other members away before serving
  // it; should a member end up here anyway (or stop being the host), they are sent home at once.
  const denied = error?.status === 403;
  useEffect(() => {
    if (denied) location.replace('/');
  }, [denied]);

  if (denied) return null;

  if (!stage) {
    return (
      <div className="stage stage-message">
        {error ? (
          <>
            <p>{error.status === 401 ? '请先登录' : '连接不上服务器'}</p>
            <a className="btn btn-line" href={error.status === 401 ? `/api/auth/login?next=${encodeURIComponent(location.pathname + location.search)}` : '/'}>
              {error.status === 401 ? '飞书登录' : '返回'}
            </a>
          </>
        ) : (
          <Star className="spinner" size={26} />
        )}
      </div>
    );
  }

  const awaitingGuess = stage.ceremony?.step === 'call' && stage.ceremony.person !== null && stage.ceremony.guessId === null;
  const scene = stage.phase === 'awards' ? `awards:${stage.awards?.scene}` : stage.phase === 'mission' ? 'lobby' : stage.phase;

  return (
    <div className="stage" data-controls={controls || undefined} onMouseMove={wake} onTouchStart={wake}>
      <Crossfade id={scene}>
        {stage.phase === 'ceremony' ? (
          <CeremonyStage stage={stage} api={api} />
        ) : stage.phase === 'awards' ? (
          <AwardsStage stage={stage} api={api} />
        ) : (
          <Gathering stage={stage} />
        )}
      </Crossfade>

      <div className="stage-controls">
        {stage.demo && <span className="stage-badge">彩排</span>}
        <button onClick={() => act('prev')} aria-label="上一步">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M14.5 5.5L8 12l6.5 6.5" />
          </svg>
        </button>
        <button onClick={() => act('next')} aria-label="下一步" disabled={awaitingGuess || sending}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9.5 5.5L16 12l-6.5 6.5" />
          </svg>
        </button>
        <button onClick={toggleFullscreen} aria-label="全屏">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 9.5V5h4.5M19 9.5V5h-4.5M5 14.5V19h4.5M19 14.5V19h-4.5" />
          </svg>
        </button>
        {stage.demo && (
          <>
            {/* Rehearse at the size of the real team: each press moves to the next size and starts over. */}
            <button
              className="stage-text"
              aria-label={`彩排人数 ${stage.people.length}，点击切换`}
              onClick={() => {
                const next = REHEARSAL_SIZES.find((size) => size > stage.people.length) ?? REHEARSAL_SIZES[0];
                post('/api/admin/demo/reset', { people: next }).then(refresh).catch((failure) => toast(messageOf(failure)));
              }}
            >
              {stage.people.length} 人
            </button>
            <button
              className="stage-text"
              onClick={() => {
                post('/api/admin/demo/reset').then(refresh).catch((failure) => toast(messageOf(failure)));
              }}
            >
              重新开始
            </button>
          </>
        )}
        {!rehearsal && (
          <a className="stage-text" href="/admin">
            后台
          </a>
        )}
      </div>
    </div>
  );
}

/** Before the show: the title, a way in, and everyone who has arrived. */
function Gathering({ stage }: { stage: StageState }) {
  const [ref, { height }] = useSize<HTMLDivElement>();
  const unit = height / 100;
  const count = stage.people.length;
  // Ornaments shrink a little as the room fills up.
  const size = unit * (count > 26 ? 6.2 : count > 16 ? 7.4 : 8.6);
  const mission = stage.mission;

  return (
    <div className="gathering" ref={ref}>
      <div className="gathering-garland">{unit > 0 && <Garland people={stage.people} size={size} gap={0.5} drop={0.42} />}</div>

      <div className="gathering-main">
        <div className="gathering-title">
          <span className="caps">Arizona Team</span>
          <h1 className="display gilt">Christmas</h1>
          <div className="lockup-year">
            <span />
            <em className="numeral">2026</em>
            <span />
          </div>
          {mission ? (
            <p className="gathering-count">
              <b className="numeral gilt" key={mission.photos}>
                {mission.photos}
              </b>
              <span>
                张秘密合影
                <i>
                  {mission.uploaders} / {mission.total} 位天使已出动
                </i>
              </span>
            </p>
          ) : (
            <p className="gathering-count">
              <b className="numeral gilt" key={count}>
                {count}
              </b>
              <span>位已到场</span>
            </p>
          )}
        </div>
        <JoinTag url={stage.joinUrl} caption={mission ? '打开网站' : '扫码加入'} />
      </div>
    </div>
  );
}
