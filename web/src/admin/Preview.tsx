import '../styles/admin.css';
import { useEffect, useState } from 'react';
import type { MemberPreview, PreviewScene } from '../../../shared/types.ts';
import { messageOf, post } from '../lib/api.ts';
import { AWARDS, PAPARAZZI } from '../lib/awards.ts';
import { useLive } from '../lib/live.ts';
import { MemberView } from '../pages/Home.tsx';
import { Welcome } from '../pages/Welcome.tsx';
import { Confirm, useToast } from '../ui/feedback.tsx';
import { Star } from '../ui/ornaments.tsx';

const SCENES: { group: string; items: [PreviewScene, string][] }[] = [
  { group: '集结', items: [['welcome', '登录前'], ['lobby', '已到场'], ['excluded', '暂未加入名单']] },
  { group: '守护', items: [['mission', '密信与上传照片'], ['outsider', '未参与匹配']] },
  { group: '揭晓', items: [['waiting', '等待揭晓'], ['revealed', '我的天使与合影']] },
  { group: '颁奖', items: [
    ['paparazzi', PAPARAZZI.title],
    ['vote-useless', '投票 · ' + AWARDS.useless.title], ['vote-surprise', '投票 · ' + AWARDS.surprise.title],
    ['result-useless', '开奖 · ' + AWARDS.useless.title], ['result-surprise', '开奖 · ' + AWARDS.surprise.title],
    ['end', '获奖名单'],
  ] },
];

export default function Preview() {
  const { data, error, refresh } = useLive<MemberPreview>('/api/admin/preview', { stream: true });
  const toast = useToast();
  const [reset, setReset] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (error?.status === 403) location.replace('/');
  }, [error]);

  async function change(scene: PreviewScene | 'reset') {
    if (busy) return;
    setBusy(true);
    try {
      if (scene === 'reset') await post('/api/admin/demo/reset');
      else await post('/api/admin/preview', { scene });
      await refresh();
      setReset(false);
    } catch (failure) {
      toast(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  if (error?.status === 403) return null;
  if (error?.status === 401) return <main className="center-screen"><a className="btn btn-solid" href="/api/auth/login?next=/admin/preview">飞书登录</a></main>;
  if (!data) return <main className="center-screen">{error ? '连接不上服务器，请稍后刷新' : <Star size={22} className="spinner" />}</main>;

  const { member, scene } = data;
  return <>
    <nav className="preview-tools" aria-label="成员体验">
      <div className="preview-top">
        <a href="/admin" className="link">返回后台</a>
        <strong>成员体验 · 彩排</strong>
        <button className="link" onClick={() => setReset(true)}>重置彩排</button>
      </div>
      <div className="preview-picker">
        <select aria-label="体验阶段" value={scene} disabled={busy} onChange={(e) => void change(e.target.value as PreviewScene)}>
          {SCENES.map(({ group, items }) => <optgroup key={group} label={group}>
            {items.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </optgroup>)}
        </select>
        {member.me && member.phase !== 'lobby' && (
          <a href="/stage?demo=1" target="_blank" rel="noreferrer" className="link is-gold">彩排大屏 ↗</a>
        )}
      </div>
    </nav>
    {member.me ? <>
      <MemberView key={scene} state={member} refresh={refresh} />
      <footer className="footer"><span>{member.me.name}</span><i /><button onClick={() => void change('welcome')}>退出体验账号</button></footer>
    </> : <Welcome login={member.login} onSignedIn={refresh} previewLogin={() => void change('lobby')} />}
    {reset && <Confirm title="重置本次彩排？" body="彩排照片、猜测和选票将清空，重新生成体验名单与配对。" confirm="重置彩排"
      danger busy={busy} onCancel={() => setReset(false)} onConfirm={() => void change('reset')} />}
  </>;
}
