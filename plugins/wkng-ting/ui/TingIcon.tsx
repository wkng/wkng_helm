// Ting's mark: a round shield. The boss in the middle is you; the six boards are your agents.
// Drawn from the Paper "Logos · Ting · Final · Shield" artboard.
const BOARDS =
  "M49 10.37A34 34 0 0 1 70.62 22.85L63.6 26.91A26 26 0 0 0 49 18.49ZM75.62 31.51A34 34 0 0 1 75.62 56.49L68.6 52.43A26 26 0 0 0 68.6 35.57ZM70.62 65.15A34 34 0 0 1 49 77.63L49 69.51A26 26 0 0 0 63.6 61.09ZM39 77.63A34 34 0 0 1 17.38 65.15L24.4 61.09A26 26 0 0 0 39 69.51ZM12.38 56.49A34 34 0 0 1 12.38 31.51L19.4 35.57A26 26 0 0 0 19.4 52.43ZM17.38 22.85A34 34 0 0 1 39 10.37L39 18.49A26 26 0 0 0 24.4 26.91Z";

export function TingIcon({ className, center = "currentColor" }: { className?: string; center?: string }) {
  return (
    <svg viewBox="0 0 88 88" className={className} aria-hidden="true">
      <path d={BOARDS} fill="currentColor" stroke="currentColor" strokeWidth={4} strokeLinejoin="round" />
      <circle cx="44" cy="44" r="16" fill={center} />
    </svg>
  );
}
