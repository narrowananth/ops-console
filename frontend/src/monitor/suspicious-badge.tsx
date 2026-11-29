/** Marks an Alert whose route or log line matches an attack-probe pattern. A label only; the tooltip says which. */
export function SuspiciousBadge({ reason }: { reason: string | null }) {
  if (!reason) return null;
  return (
    <span
      title={reason}
      className="inline-flex flex-none items-center rounded-full bg-warn/15 px-2 py-px text-[11px] font-semibold text-warn"
    >
      Suspicious
    </span>
  );
}
