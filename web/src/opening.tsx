// The top of the start page: the class photo that comes to life, and in its sky what this is about.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { lang, t } from './i18n.ts';
import { playPhoto } from './photo/play.ts';
import layers from './photo/layers.json';
import './photo/photo.css';

const small = matchMedia('(max-width: 700px)'), calm = matchMedia('(prefers-reduced-motion: reduce)');

/** `children`: the head of the page, it stands in the sky too. */
export function Opening({ children, onStart }: { children: ComponentChildren; onStart(): void }) {
  const [phone, setPhone] = useState(small.matches), photo = useRef<HTMLDivElement>(null), played = useRef(false), name = phone ? 'phone' : 'page';
  useEffect(() => { const change = () => setPhone(small.matches); small.addEventListener('change', change); return () => small.removeEventListener('change', change); }, []);
  // It comes to life once. Who turns the phone over sees the other picture at rest.
  useEffect(() => { const stop = playPhoto(photo.current!, name, played.current || calm.matches, lang === 'de'); played.current = true; return stop; }, [name]);
  const { sky, width, height, layers: parts } = layers[name], heads = Math.min(...parts.filter((p) => p.name.startsWith('row')).map((p) => p.y));
  return <div class="opening" style={{ background: sky, '--ratio': `${width / height}`, '--heads': `${heads}` }}>
    {children}
    <div class="words">
      <h1>{t('One pot pays for the class trip.')}</h1>
      <p>{t('All families pay in, and everybody sees what it is spent on. What is left goes back.')}</p>
      <button type="button" class="btn big" onClick={onStart}>{t('See how it works')}</button>
    </div>
    <div class={`photo is-${name}`} key={name} ref={photo} role="img" aria-label={t('Class 7b at the sea. The coins of 24 families fill one pot, and the teacher pays for the accommodation with the card.')} />
  </div>;
}
