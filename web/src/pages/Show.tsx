import { useState, type CSSProperties } from 'react';
import type { ClientState, Person, PhotoInfo, Winners } from '../../../shared/types.ts';
import { memberUrl, messageOf, photoUrl, post } from '../lib/api.ts';
import { AWARDS, PAPARAZZI } from '../lib/awards.ts';
import { Bauble } from '../ui/Bauble.tsx';
import { useToast } from '../ui/feedback.tsx';
import { Lightbox } from '../ui/Lightbox.tsx';
import { Rule, Star, Wings, WreathArt } from '../ui/ornaments.tsx';

/** While the big screen has the floor, phones stay quiet. */
export function Showtime({ label }: { label: string }) {
  return (
    <main className="showtime">
      <div className="showtime-wreath" aria-hidden="true">
        <WreathArt radius={400} leaves={150} berries={7} weight={3} />
        <Star size={26} />
      </div>
      <p className="label">{label}</p>
      <h2 className="showtime-title">请看大屏幕</h2>
    </main>
  );
}

/** After matching, someone who was not part of it. */
export function Outsider() {
  return (
    <main className="showtime">
      <div className="showtime-wreath" aria-hidden="true">
        <WreathArt radius={400} leaves={150} berries={7} weight={3} />
        <Star size={26} />
      </div>
      <h2 className="showtime-title">天使已各就各位</h2>
      <p className="quiet">这次的名单里没有你</p>
    </main>
  );
}

function PhotoWall({ photos }: { photos: PhotoInfo[] }) {
  const [viewing, setViewing] = useState<number | null>(null);
  return (
    <>
      <div className="album-grid">
        {photos.map((photo, index) => (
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
      {viewing !== null && <Lightbox photos={photos} start={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

/** Once your angel has been revealed on stage: who it was, and what they caught on camera. */
export function MyAngel({ reveal }: { reveal: NonNullable<ClientState['reveal']> }) {
  return (
    <section className="angel">
      <p className="label rise">你的守护天使</p>
      <div className="angel-figure rise" style={{ '--i': 1 } as CSSProperties}>
        <Wings />
        <Bauble person={reveal.angel} size="116px" halo cap={false} />
      </div>
      <h2 className="ward-name rise" style={{ '--i': 2 } as CSSProperties}>
        {reveal.angel.name}
      </h2>
      {reveal.photos.length > 0 && (
        <div className="rise" style={{ '--i': 3 } as CSSProperties}>
          <Rule className="mission-rule" />
          <header className="album-head">
            <span className="label">TA 镜头里的你</span>
            <span className="album-count">
              <b className="numeral gilt">{reveal.photos.length}</b>张
            </span>
          </header>
          <PhotoWall photos={reveal.photos} />
        </div>
      )}
    </section>
  );
}

export function Ceremony({ state }: { state: ClientState }) {
  if (!state.reveal) return <Showtime label="守护天使 · 揭晓中" />;
  return (
    <main className="keepsake">
      <MyAngel reveal={state.reveal} />
    </main>
  );
}

function Vote({ vote, refresh }: { vote: NonNullable<NonNullable<ClientState['awards']>['vote']>; refresh: () => Promise<void> }) {
  const toast = useToast();
  const [choice, setChoice] = useState<Person | null>(null);
  const [sending, setSending] = useState(false);
  const award = AWARDS[vote.award];
  const voted = vote.myVote === null ? null : (vote.candidates.find((person) => person.id === vote.myVote) ?? null);
  // A long ballot goes four across, so finding someone takes less scrolling.
  const dense = vote.candidates.length > 20;

  const cast = async () => {
    if (!choice || sending) return;
    setSending(true);
    try {
      await post(memberUrl('/api/votes'), { award: vote.award, candidateId: choice.id });
    } catch (error) {
      toast(messageOf(error));
    } finally {
      await refresh();
      setSending(false);
    }
  };

  return (
    <section className="vote">
      <p className="label rise">投票 · {award.round}</p>
      <h2 className="vote-title rise" style={{ '--i': 1 } as CSSProperties}>
        {award.title}
      </h2>

      {vote.myVote !== null ? (
        <div className="voted rise" style={{ '--i': 2 } as CSSProperties}>
          {voted && <Bauble person={voted} size="112px" />}
          <p className="voted-name">{voted?.name}</p>
          <span className="voted-stamp">已投</span>
          <p className="quiet">结果稍后在大屏幕揭晓</p>
        </div>
      ) : (
        <>
          <div
            className="ballot rise"
            style={{ '--i': 2 } as CSSProperties}
            data-chosen={choice ? '' : undefined}
            data-dense={dense || undefined}
          >
            {vote.candidates.map((person) => (
              <button
                key={person.id}
                className="candidate"
                aria-pressed={choice?.id === person.id}
                onClick={() => setChoice(choice?.id === person.id ? null : person)}
              >
                <Bauble person={person} size={dense ? '54px' : '64px'} cap={false} />
                <span>{person.name}</span>
              </button>
            ))}
          </div>
          <div className="vote-bar" data-ready={choice ? '' : undefined}>
            <button className="btn btn-solid" disabled={!choice || sending} onClick={cast}>
              {choice ? `投给 ${choice.name}` : '选一位'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function WinnerRow({ title, people, detail }: { title: string; people: Person[]; detail?: string }) {
  if (people.length === 0) return null;
  return (
    <div className="winner">
      <div className="winner-faces">
        {people.map((person) => (
          <Bauble key={person.id} person={person} size="54px" cap={false} />
        ))}
      </div>
      <div className="winner-text">
        <span className="label">{title}</span>
        <strong>{people.map((person) => person.name).join('、')}</strong>
      </div>
      {detail && <em className="numeral winner-detail">{detail}</em>}
    </div>
  );
}

function Finale({ winners }: { winners: Winners }) {
  return (
    <section className="finale">
      <span className="caps rise">Arizona Team</span>
      <h1 className="display gilt finale-title rise" style={{ '--i': 1 } as CSSProperties}>
        Merry
        <br />
        Christmas
      </h1>
      <div className="winners rise" style={{ '--i': 3 } as CSSProperties}>
        <WinnerRow
          title={PAPARAZZI.title}
          people={winners.paparazzi?.people ?? []}
          detail={winners.paparazzi ? String(winners.paparazzi.count) : undefined}
        />
        <WinnerRow title={AWARDS.useless.title} people={winners.useless} />
        <WinnerRow title={AWARDS.surprise.title} people={winners.surprise} />
      </div>
    </section>
  );
}

export function Awards({ state, refresh }: { state: ClientState; refresh: () => Promise<void> }) {
  const awards = state.awards!;
  if (awards.vote) {
    return (
      <main className="keepsake">
        <Vote key={awards.vote.award} vote={awards.vote} refresh={refresh} />
      </main>
    );
  }
  if (awards.scene === 'end' && awards.winners) {
    return (
      <main className="keepsake">
        <Finale winners={awards.winners} />
        {state.reveal && (
          <>
            <Rule className="keepsake-rule" />
            <MyAngel reveal={state.reveal} />
          </>
        )}
      </main>
    );
  }
  return <Showtime label="颁奖典礼" />;
}
