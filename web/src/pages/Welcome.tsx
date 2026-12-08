import { useEffect, useState, type FormEvent } from 'react';
import type { ClientState } from '../../../shared/types.ts';
import { messageOf, post } from '../lib/api.ts';
import { useToast } from '../ui/feedback.tsx';
import { Star } from '../ui/ornaments.tsx';

const LOGIN_ERRORS: Record<string, string> = {
  FEISHU_NOT_CONFIGURED: '飞书登录还没有配置好',
  LOGIN_EXPIRED: '登录超时了，请再试一次',
  CANCELLED: '已取消登录',
  TENANT_FORBIDDEN: '这个账号不在团队内',
  FEISHU_REJECTED: '飞书登录没有完成，请再试一次',
  FEISHU_UNAVAILABLE: '暂时连不上飞书，请稍后再试',
  IDENTITY_INVALID: '没能读取到你的飞书身份',
  RATE_LIMITED: '尝试得太频繁了，请稍等一下',
};

export function Lockup() {
  return (
    <div className="lockup">
      <span className="caps rise" style={{ '--i': 1 } as React.CSSProperties}>
        Arizona Team
      </span>
      <h1 className="lockup-title display gilt rise" style={{ '--i': 2 } as React.CSSProperties}>
        Christmas
      </h1>
      <div className="lockup-year rise" style={{ '--i': 3 } as React.CSSProperties}>
        <span />
        <em className="numeral">2026</em>
        <span />
      </div>
    </div>
  );
}

export function Welcome({ login, onSignedIn, previewLogin }: { login: ClientState['login']; onSignedIn: () => void; previewLogin?: () => void }) {
  const toast = useToast();
  const [leaving, setLeaving] = useState(false);
  const next = location.pathname + location.search;

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const code = params.get('login_error');
    if (!code) return;
    toast(LOGIN_ERRORS[code] ?? '登录没有成功，请再试一次');
    params.delete('login_error');
    const query = params.toString();
    history.replaceState(null, '', location.pathname + (query ? `?${query}` : ''));
  }, [toast]);

  return (
    <main className="welcome">
      <div className="welcome-star" aria-hidden="true">
        <span className="welcome-thread" />
        <Star size={30} />
      </div>

      <Lockup />

      <div className="welcome-actions rise" style={{ '--i': 5 } as React.CSSProperties}>
        {previewLogin ? <button className="btn btn-solid" onClick={previewLogin}>飞书登录</button> : login.feishu || !login.dev ? (
          <a
            className={`btn btn-solid ${leaving ? 'is-busy' : ''}`}
            href={`/api/auth/login?next=${encodeURIComponent(next.replace(/[?&]login_error=[^&]*/, ''))}`}
            onClick={() => setLeaving(true)}
          >
            飞书登录
          </a>
        ) : null}
        {login.dev && <DevLogin onSignedIn={onSignedIn} />}
      </div>
    </main>
  );
}

/** Shown only when the server runs with DEV_LOGIN=1 on a developer's machine. */
function DevLogin({ onSignedIn }: { onSignedIn: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      await post('/api/dev/login', { name: name.trim() });
      onSignedIn();
    } catch (error) {
      toast(messageOf(error));
    }
  };
  return (
    <form className="dev-login" onSubmit={submit}>
      <input value={name} onChange={(event) => setName(event.target.value)} placeholder="开发登录 · 输入名字" aria-label="开发登录名字" />
      <button className="btn btn-line btn-small" type="submit">
        进入
      </button>
    </form>
  );
}
