export default function Orb({ size = 32, thinking = false }: { size?: number; thinking?: boolean }) {
  return (
    <span className={`orb ${thinking ? 'thinking' : ''}`} style={{ width: size, height: size }} aria-hidden>
      <span className="orb-core" />
    </span>
  );
}
