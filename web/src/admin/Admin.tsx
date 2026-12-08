import '../styles/admin.css';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { AdminState, AwardKey, AwardsScene, Phase } from '../../../shared/types.ts';
import { messageOf, post } from '../lib/api.ts';
import { AWARDS, PAPARAZZI } from '../lib/awards.ts';
import { useLive } from '../lib/live.ts';
import { Bauble } from '../ui/Bauble.tsx';
import { Confirm, useToast } from '../ui/feedback.tsx';
import { Star } from '../ui/ornaments.tsx';

const PHASES: { key: Phase; name: string }[] = [
  { key: 'lobby', name: '集结' },
  { key: 'mission', name: '守护' },
  { key: 'ceremony', name: '揭晓' },
  { key: 'awards', name: '颁奖' },
];

const SCENES: { key: AwardsScene; name: string; vote?: AwardKey }[] = [
  { key: 'paparazzi', name: PAPARAZZI.title },
  { key: 'vote-useless', name: `投票 · ${AWARDS.useless.title}`, vote: 'useless' },
  { key: 'vote-surprise', name: `投票 · ${AWARDS.surprise.title}`, vote: 'surprise' },
  { key: 'result-useless', name: `开奖 · ${AWARDS.useless.title}` },
  { key: 'result-surprise', name: `开奖 · ${AWARDS.surprise.title}` },
  { key: 'end', name: 'Merry Christmas' },
];

interface Ask {
  title: string;
  body?: ReactNode;
  confirm: string;
  danger?: boolean;
  run: () => Promise<unknown>;
}

/** The host's control room. It runs the event without showing a single secret. */
export default function Admin() {
  const toast = useToast();
  const { data: state, error, refresh } = useLive<AdminState>('/api/admin/state', { stream: true });
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async (work: () => Promise<unknown>) => {
      if (busy) return;
      setBusy(true);
      try {
        await work();
        await refresh();
      } catch (failure) {
        toast(messageOf(failure));
      } finally {
        setBusy(false);
      }
    },
    [busy, refresh, toast],
  );

  // This page is the host's alone. The server already turns other members away before serving it;
  // should a member end up here anyway (or stop being the host), they are sent home at once.
  const denied = error?.status === 403;
  useEffect(() => {
    if (denied) location.replace('/');
  }, [denied]);

  if (denied) return null;

  if (!state) {
    return (
      <main className="admin center-screen">
        {error ? (
          <div className="admin-denied">
            <p>{error.status === 401 ? '请先登录' : '连接不上服务器'}</p>
            {error.status === 401 ? (
              <a className="btn btn-line" href={`/api/auth/login?next=${encodeURIComponent('/admin')}`}>
                飞书登录
              </a>
            ) : (
              <a className="btn btn-line" href="/">
                返回
              </a>
            )}
          </div>
        ) : (
          <Star className="spinner" size={22} />
        )}
      </main>
    );
  }

  const show = (action: 'next' | 'prev') => run(() => post('/api/admin/show', { action }));
  const toPhase = (phase: Phase) => () => post('/api/admin/phase', { phase });
  const present = state.users.filter((user) => !user.excluded);
  const participants = state.users.filter((user) => user.participant);
  const uploaded = participants.filter((user) => user.uploaded).length;
  const phaseIndex = PHASES.findIndex((phase) => phase.key === state.phase);
  const { ceremony, awards } = state;

  const ceremonyLine =
    ceremony.index < 0
      ? '开场'
      : ceremony.index >= ceremony.total
        ? '全部揭晓完毕'
        : `${ceremony.index + 1} / ${ceremony.total} · ${ceremony.person?.name ?? ''}`;
  const stepLine =
    ceremony.index < 0 || ceremony.index >= ceremony.total
      ? ''
      : ceremony.step === 'call'
        ? '在大屏点选守护天使'
        : ceremony.step === 'reveal'
          ? '花环揭晓'
          : '展示照片';

  const goPhase = (target: Phase) => {
    if (target === state.phase || target === 'lobby' || state.phase === 'lobby') return;
    const asks: Record<Exclude<Phase, 'lobby'>, Ask> = {
      mission: { title: '回到守护阶段？', body: '重新开放照片上传，揭晓进度会保留。', confirm: '回到守护', run: toPhase('mission') },
      ceremony: { title: '进入会议模式？', body: '照片上传随即截止，大屏切换到揭晓环节。', confirm: '开始揭晓', run: toPhase('ceremony') },
      awards: { title: '进入颁奖环节？', body: '大屏切换到颁奖，所有人的守护天使都视为已揭晓。', confirm: '开始颁奖', run: toPhase('awards') },
    };
    setAsk(asks[target]);
  };

  return (
    <main className="admin">
      <header className="admin-top">
        <a href="/" className="link">
          返回
        </a>
        <h1 className="label">后台</h1>
        <span className="admin-links">
          <a href="/admin/preview" className="link">成员体验</a>
          <a href="/stage?demo=1" target="_blank" rel="noreferrer" className="link">
            彩排
          </a>
          <a href="/stage" target="_blank" rel="noreferrer" className="link is-gold">
            大屏
          </a>
        </span>
      </header>

      {!state.feishu && <p className="admin-warning">飞书登录尚未配置，成员暂时无法登录</p>}

      <nav className="rail" aria-label="活动阶段">
        {PHASES.map((phase, position) => (
          <button
            key={phase.key}
            className="rail-stop"
            data-state={position < phaseIndex ? 'past' : position === phaseIndex ? 'now' : 'next'}
            disabled={phase.key === 'lobby' || state.phase === 'lobby' || phase.key === state.phase || busy}
            onClick={() => goPhase(phase.key)}
          >
            <i>{position === phaseIndex ? <Star size={13} /> : null}</i>
            <span>{phase.name}</span>
          </button>
        ))}
      </nav>

      <section className="panel">
        {state.phase === 'lobby' && (
          <>
            <p className="panel-figure">
              <b className="numeral gilt">{present.length}</b>
              <span>位已到场</span>
            </p>
            <button
              className="btn btn-solid panel-main"
              disabled={present.length < 3 || busy}
              onClick={() =>
                setAsk({
                  title: `为 ${present.length} 位成员匹配？`,
                  body: '每个人会立刻看到自己守护的人。之后登录的成员不会被分配。',
                  confirm: '开始匹配',
                  run: () => post('/api/admin/match'),
                })
              }
            >
              匹配守护天使
            </button>
            {present.length < 3 && <p className="quiet">至少需要 3 位成员</p>}
          </>
        )}

        {state.phase === 'mission' && (
          <>
            <p className="panel-figure">
              <b className="numeral gilt">{state.photos}</b>
              <span>
                张秘密合影
                <em>
                  {uploaded} / {participants.length} 位已上传
                </em>
              </span>
            </p>
            <button className="btn btn-solid panel-main" disabled={busy} onClick={() => goPhase('ceremony')}>
              进入会议模式
            </button>
          </>
        )}

        {state.phase === 'ceremony' && (
          <>
            <p className="panel-now">
              <strong>{ceremonyLine}</strong>
              {stepLine && <span>{stepLine}</span>}
            </p>
            <Remote busy={busy} onPrev={() => show('prev')} onNext={() => show('next')} />
          </>
        )}

        {state.phase === 'awards' && (
          <>
            <ol className="scenes">
              {SCENES.map((scene) => {
                const votes = scene.vote ? awards.votes[scene.vote] : null;
                return (
                  <li key={scene.key}>
                    <button
                      data-now={scene.key === awards.scene || undefined}
                      disabled={busy || scene.key === awards.scene}
                      onClick={() => run(() => post('/api/admin/show', { action: 'scene', scene: scene.key }))}
                    >
                      <i>{scene.key === awards.scene ? <Star size={11} /> : null}</i>
                      <span>{scene.name}</span>
                      {votes && (
                        <em className="numeral">
                          {votes.voted} / {votes.total}
                        </em>
                      )}
                    </button>
                  </li>
                );
              })}
            </ol>
            <Remote busy={busy} onPrev={() => show('prev')} onNext={() => show('next')} />
          </>
        )}
      </section>

      <section className="roster">
        <header className="roster-head">
          <span className="label">成员</span>
          <span className="quiet">{state.users.length} 位</span>
        </header>
        <ul>
          {state.users.map((user) => (
            <li key={user.id} data-out={user.excluded || (state.phase !== 'lobby' && !user.participant) || undefined}>
              <Bauble person={user} size="38px" cap={false} />
              <span className="roster-name">
                {user.name}
                {user.admin && <em>管理员</em>}
              </span>
              {state.phase === 'lobby' ? (
                <button
                  className="toggle"
                  role="switch"
                  aria-checked={!user.excluded}
                  aria-label={`${user.name} 参与匹配`}
                  disabled={busy}
                  onClick={() => run(() => post(`/api/admin/users/${user.id}/exclude`, { excluded: !user.excluded }))}
                >
                  <i />
                </button>
              ) : user.participant ? (
                <span className="roster-mark" data-on={user.uploaded || undefined}>
                  {user.uploaded ? '已上传' : '未上传'}
                </span>
              ) : (
                <span className="roster-mark">未参与</span>
              )}
            </li>
          ))}
        </ul>
        {state.users.length === 0 && <p className="quiet roster-empty">还没有人登录</p>}
      </section>

      {state.phase !== 'lobby' && (
        <details className="more">
          <summary>更多</summary>
          <div className="more-actions">
            {state.canUnmatch && (
              <button
                className="btn btn-line btn-small"
                onClick={() =>
                  setAsk({
                    title: '撤销匹配？',
                    body: '回到集结阶段，重新匹配后每个人守护的对象都会改变。',
                    confirm: '撤销',
                    danger: true,
                    run: () => post('/api/admin/unmatch'),
                  })
                }
              >
                撤销匹配
              </button>
            )}
            <button
              className="btn btn-line btn-small"
              onClick={() =>
                setAsk({
                  title: '从头开始揭晓？',
                  body: '已记录的猜测和揭晓进度会清空，上台顺序重新随机。',
                  confirm: '重新开始',
                  danger: true,
                  run: () => post('/api/admin/show', { action: 'restart' }),
                })
              }
            >
              从头开始揭晓
            </button>
            {(['useless', 'surprise'] as const).map((award) => (
              <button
                key={award}
                className="btn btn-line btn-small"
                onClick={() =>
                  setAsk({
                    title: `清空「${AWARDS[award].title}」的投票？`,
                    body: `已投的 ${awards.votes[award].voted} 票会被删除，无法恢复。`,
                    confirm: '清空',
                    danger: true,
                    run: () => post('/api/admin/votes/reset', { award }),
                  })
                }
              >
                清空{AWARDS[award].round}投票
              </button>
            ))}
          </div>
        </details>
      )}

      {ask && (
        <Confirm
          title={ask.title}
          body={ask.body}
          confirm={ask.confirm}
          danger={ask.danger}
          busy={busy}
          onCancel={() => setAsk(null)}
          onConfirm={() => {
            void run(ask.run).then(() => setAsk(null));
          }}
        />
      )}
    </main>
  );
}

function Remote({ busy, onPrev, onNext }: { busy: boolean; onPrev: () => void; onNext: () => void }) {
  return (
    <div className="remote">
      <button className="btn btn-line" disabled={busy} onClick={onPrev}>
        上一步
      </button>
      <button className="btn btn-solid" disabled={busy} onClick={onNext}>
        下一步
      </button>
    </div>
  );
}
