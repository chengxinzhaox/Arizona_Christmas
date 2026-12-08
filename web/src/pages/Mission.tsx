import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { ClientState, PhotoInfo } from '../../../shared/types.ts';
import { del, memberUrl, messageOf, photoUrl, post } from '../lib/api.ts';
import { PhotoError, preparePhoto, uploadPhoto } from '../lib/photo.ts';
import { Bauble } from '../ui/Bauble.tsx';
import { Confirm, useToast } from '../ui/feedback.tsx';
import { Lightbox } from '../ui/Lightbox.tsx';
import { Rule, Seal, Star } from '../ui/ornaments.tsx';

type Opening = 'idle' | 'saving' | 'opening' | 'opened';

export function Mission({ state, refresh }: { state: ClientState; refresh: () => Promise<void> }) {
  const mission = state.mission!;
  const toast = useToast();
  const [opening, setOpening] = useState<Opening>('idle');
  const [wardVisible, setWardVisible] = useState(false);
  const leftPage = useRef(false);

  useEffect(() => {
    const hideWard = () => {
      leftPage.current = true;
      setWardVisible(false);
      setOpening((current) => current === 'opening' ? 'opened' : current);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') hideWard();
    };
    window.addEventListener('pagehide', hideWard);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', hideWard);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    if (opening !== 'opening') return;
    const timer = window.setTimeout(() => setOpening('opened'), 1500);
    return () => window.clearTimeout(timer);
  }, [opening]);

  const open = async () => {
    if (opening !== 'idle') return;
    leftPage.current = false;
    setOpening('saving');
    try {
      const result = await post<{ firstOpen: boolean }>(memberUrl('/api/mission/open'), { envelopeId: mission.envelopeId });
      const reveal = result.firstOpen && !leftPage.current && document.visibilityState === 'visible';
      setWardVisible(reveal);
      setOpening(reveal ? 'opening' : 'opened');
    } catch (error) {
      toast(messageOf(error));
      setOpening('idle');
    }
    await refresh();
  };

  const showAlbum = opening === 'opened' || opening === 'opening' || (opening === 'idle' && mission.envelopeOpened);
  return (
    <main className="mission" data-opening={opening === 'opening' || undefined}>
      {(!showAlbum || opening === 'opening') && (
        <Envelope opening={opening === 'opening'} busy={opening !== 'idle'} onOpen={open} />
      )}
      {showAlbum && <Opened state={state} refresh={refresh} wardVisible={wardVisible} onToggle={() => setWardVisible((value) => !value)} />}
    </main>
  );
}

function Envelope({ opening, busy, onOpen }: { opening: boolean; busy: boolean; onOpen: () => void }) {
  return (
    <div className="envelope-scene" data-opening={opening || undefined}>
      <p className="label envelope-label">仅你可见</p>
      <button className="envelope" onClick={onOpen} disabled={busy} aria-label="打开密信">
        <span className="envelope-back" />
        <span className="envelope-glow" />
        <span className="envelope-front">
          <svg viewBox="0 0 280 186" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 186L140 100L280 186" fill="none" stroke="#b9a981" strokeOpacity="0.5" />
          </svg>
        </span>
        <span className="envelope-flap" />
        <span className="envelope-seal">
          <Seal size={74} />
        </span>
      </button>
      <p className="quiet envelope-hint">轻触封蜡</p>
    </div>
  );
}

interface Pending {
  key: string;
  preview: string | null;
}

function Opened({ state, refresh, wardVisible, onToggle }: {
  state: ClientState;
  refresh: () => Promise<void>;
  wardVisible: boolean;
  onToggle: () => void;
}) {
  const mission = state.mission!;
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [viewing, setViewing] = useState<number | null>(null);
  const [removing, setRemoving] = useState<PhotoInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const count = mission.photos.length;
  const room = mission.max - count - pending.length;

  const add = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      if (files.length > room) toast(`最多还能上传 ${Math.max(0, room)} 张`);
      const accepted = files.slice(0, Math.max(0, room)).map((file, index) => ({ file, key: `${Date.now()}-${index}` }));
      setPending((current) => [...accepted.map(({ key }) => ({ key, preview: null })), ...current]);
      // One at a time: decoding several large photos at once is too much for a phone.
      for (const { file, key } of accepted) {
        queue.current = queue.current.then(async () => {
          let preview: string | null = null;
          try {
            const photo = await preparePhoto(file);
            preview = photo.preview;
            setPending((current) => current.map((item) => (item.key === key ? { ...item, preview } : item)));
            await uploadPhoto(photo);
            await refresh();
          } catch (error) {
            toast(error instanceof PhotoError ? error.message : '上传没有成功，请再试一次');
          } finally {
            setPending((current) => current.filter((item) => item.key !== key));
            if (preview) URL.revokeObjectURL(preview);
          }
        });
      }
    },
    [refresh, room, toast],
  );

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await del(memberUrl(`/api/photos/${removing.id}`));
      await refresh();
      setRemoving(null);
    } catch (error) {
      toast(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mission-open">
      <section className="ward">
        <button
          className="btn btn-line btn-small"
          aria-expanded={wardVisible}
          onClick={onToggle}
        >
          {wardVisible ? '隐藏守护对象' : '查看守护对象'}
        </button>
        {wardVisible && (
          <>
            <div className="ward-bauble">
              <Bauble person={mission.ward} size="116px" />
            </div>
            <h2 className="ward-name">{mission.ward.name}</h2>
          </>
        )}
      </section>

      <Rule className="mission-rule" />

      <section className="album">
        <header className="album-head">
          <span className="label">秘密合影</span>
          <span className="album-count">
            <b className="numeral gilt" key={count}>
              {count}
            </b>
            张
          </span>
        </header>

        <div className="album-grid">
          {mission.open && room > 0 && (
            <button className="album-add" onClick={() => input.current?.click()} aria-label="添加照片">
              <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
                <path d="M12 4v16M4 12h16" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
              </svg>
            </button>
          )}
          {pending.map((item) => (
            <div key={item.key} className="album-tile is-pending">
              {item.preview && <img src={item.preview} alt="" />}
              <Star className="spinner" size={16} />
            </div>
          ))}
          {mission.photos.map((photo, index) => (
            <button
              key={photo.id}
              className="album-tile"
              style={{ '--i': Math.min(index, 12) } as CSSProperties}
              onClick={() => setViewing(index)}
              aria-label={`第 ${index + 1} 张照片`}
            >
              <img src={photoUrl(photo.id, 'thumb')} alt="" loading="lazy" />
            </button>
          ))}
        </div>

        <p className="quiet album-note">
          {!mission.open ? '上传已经截止' : count === 0 ? '带上礼物的一角或圣诞袜，和 TA 悄悄合个影' : '圣诞活动当天才会公开'}
        </p>

        <input
          ref={input}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            add(Array.from(event.target.files ?? []));
            event.target.value = '';
          }}
        />
      </section>

      {viewing !== null && (
        <Lightbox
          photos={mission.photos}
          start={viewing}
          onClose={() => setViewing(null)}
          onDelete={mission.open ? setRemoving : undefined}
        />
      )}
      {removing && (
        <Confirm title="删除这张照片？" confirm="删除" danger busy={busy} onConfirm={remove} onCancel={() => setRemoving(null)} />
      )}
    </div>
  );
}
