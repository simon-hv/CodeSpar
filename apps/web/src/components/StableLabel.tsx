/**
 * Button label that keeps the same width whatever state it shows (e.g. "Save" / "Saving…"):
 * every label sits in the same grid cell and only `label` is visible, so the button is as wide
 * as its longest label and neighbours never jump. Hidden labels are `aria-hidden`, so the
 * accessible name stays the visible one.
 */
export function StableLabel({ label, labels }: { label: string; labels: readonly string[] }) {
  const all = labels.includes(label) ? labels : [...labels, label];
  return (
    <span className="inline-grid justify-items-center whitespace-nowrap">
      {all.map((l) => (
        <span
          key={l}
          className={`col-start-1 row-start-1 ${l === label ? '' : 'invisible'}`}
          aria-hidden={l === label ? undefined : true}
        >
          {l}
        </span>
      ))}
    </span>
  );
}
