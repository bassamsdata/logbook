import { AArrowDown, AArrowUp } from "lucide-react";
import { stepTextSize, TEXT_SIZES, textSize, useSettings } from "../lib/settings.ts";

/** Smaller, the size now (a click puts it back to the density's own), larger. */
export function TextSizeControl() {
  const settings = useSettings();
  const size = textSize(settings);
  return <span className="text-size" role="group" aria-label="Text size">
    <button type="button" className="icon-button" aria-label="Smaller text" title="Smaller (-)" disabled={size <= TEXT_SIZES.min} onClick={() => stepTextSize(-1)}><AArrowDown /></button>
    <button type="button" className="text-size-now" title="Back to the usual size (0)" aria-label={`${size} pixels. Back to the usual size`} disabled={settings.textSize === null} onClick={() => stepTextSize(0)}>{size}</button>
    <button type="button" className="icon-button" aria-label="Larger text" title="Larger (+)" disabled={size >= TEXT_SIZES.max} onClick={() => stepTextSize(1)}><AArrowUp /></button>
  </span>;
}
