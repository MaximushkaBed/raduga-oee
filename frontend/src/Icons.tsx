// Outline symbols used in the production workspace.
export const icons = {
  overview: "M4 20v-5m7 5V9m7 11V3",
  shifts: "M4 6h16v15H4z M4 10h16 M8 3v5m8-5v5",
  events: "M3 17h18c-3-3-3-6-3-8a6 6 0 0 0-12 0c0 2 0 5-3 8z M10 20q2 3 4 0",
  forecast: "M2 17l6-7 5 4 9-10",
  scenarios: "m2 8 10-5 10 5-10 5z M2 12l10 5 10-5 M2 16l10 5 10-5",
  sources:
    "M4 6a8 3 0 1 0 16 0a8 3 0 1 0-16 0 M4 6v12a8 3 0 0 0 16 0V6 M4 12a8 3 0 0 0 16 0",
  settings:
    "m9 3 1-1h4l1 3 3 1 2-1 2 4-2 2v3l2 2-2 4-3-1-2 1-1 2h-4l-1-3-3-1-2 1-2-4 2-2v-3l-2-2 2-4 3 1z M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
  help: "M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0 M9 9a3 3 0 1 1 4 3c-1 .4-1 1-1 2 M12 17h.01",
  search: "M16 10a6 6 0 1 1-12 0a6 6 0 1 1 12 0 M15 15l6 6",
  menu: "M3 6h18M3 12h18M3 18h18",
  pulse: "M1 13h4l2-7 3 14 3-18 3 14 2-5h5",
  spark: "m12 3 2.1 6.9L21 12l-6.9 2.1L12 21l-2.1-6.9L3 12l6.9-2.1z",
};
export function Icon({
  name,
  size = 20,
}: {
  name: keyof typeof icons;
  size?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}
