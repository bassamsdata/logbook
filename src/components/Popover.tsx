import { useEffect, useRef, useState, type ReactNode } from "react";

/** A button that opens a menu below it; a click outside or Esc closes it. */
export function Popover({ trigger, children, onOpen, className = "" }: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  onOpen?: () => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  const toggle = () => { if (!open) onOpen?.(); setOpen(!open); };
  return <div ref={root} className={`popover-anchor ${className}`}>
    {trigger({ open, toggle })}
    {open && <div className="menu popover" role="menu">{children(() => setOpen(false))}</div>}
  </div>;
}
