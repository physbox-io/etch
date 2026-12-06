import React, { useRef } from 'react';
import ReactDOM from 'react-dom';
import { twMerge } from 'tailwind-merge';
import { useDialogA11y } from '../hooks/useDialogA11y';

export type ModalTier = 'base' | 'elevated' | 'top';

const MODAL_TIER_Z_CLASS: Record<ModalTier, string> = {
  base: 'z-50',
  elevated: 'z-[60]',
  top: 'z-[70]',
};

export interface ModalDialogProps {
  /** Whether the modal is currently open. Defaults to `true` for lazy-mounted modal internals. */
  isOpen?: boolean;
  /** Invoked on Escape (via `useDialogA11y`) and on backdrop click when `closeOnBackdrop` is true. */
  onClose: () => void;
  /** Accessible name when no visible heading element is referenced by `ariaLabelledBy`. */
  ariaLabel?: string;
  /** ID of the heading element labelling the dialog. */
  ariaLabelledBy?: string;
  /**
   * Stacking tier:
   * - `base` (`z-50`): standard workspace modals
   * - `elevated` (`z-[60]`): modals that can open above base modals (e.g. MachineControlModal)
   * - `top` (`z-[70]`): top-level account / telemetry overlays
   */
  tier?: ModalTier;
  /** Whether clicking directly on the backdrop outside the dialog panel invokes `onClose`. */
  closeOnBackdrop?: boolean;
  /** Render into `document.body` via a portal (for modals mounted inside dropdowns/navbars). */
  portal?: boolean;
  /** Additional or overriding classes for the fixed backdrop container. */
  backdropClassName?: string;
  /** Classes for the inner `role="dialog"` panel. */
  className?: string;
  /** Optional sibling overlay elements rendered inside the backdrop (e.g. `BusyToast`, safety gate). */
  overlay?: React.ReactNode;
  children?: React.ReactNode;
}

const DEFAULT_BACKDROP =
  'fixed inset-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-4';

export const ModalDialog: React.FC<ModalDialogProps> = ({
  isOpen = true,
  onClose,
  ariaLabel,
  ariaLabelledBy,
  tier = 'base',
  closeOnBackdrop = false,
  portal = false,
  backdropClassName,
  className,
  overlay,
  children,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(dialogRef, isOpen, onClose);

  if (!isOpen) return null;

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (closeOnBackdrop && e.target === e.currentTarget) {
      onClose();
    }
  };

  const content = (
    <div
      className={twMerge(DEFAULT_BACKDROP, MODAL_TIER_Z_CLASS[tier], backdropClassName)}
      onClick={closeOnBackdrop ? handleBackdropClick : undefined}
    >
      {overlay}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={className}
      >
        {children}
      </div>
    </div>
  );

  if (portal && typeof document !== 'undefined') {
    return ReactDOM.createPortal(content, document.body);
  }
  return content;
};
