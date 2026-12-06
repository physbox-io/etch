import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import React, { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { ModalDialog } from '../src/components/ModalDialog';
import { LivingHingeModal } from '../src/components/LivingHingeModal';
import { MaterialTestModal } from '../src/components/MaterialTestModal';
import { PerforationModal } from '../src/components/PerforationModal';
import { RegistrationModal } from '../src/components/RegistrationModal';
import { PackPartsModal } from '../src/components/PackPartsModal';
import { OrnamentModal } from '../src/components/OrnamentModal';
import { ClipArtModal } from '../src/components/ClipArtModal';
import { GuestListModal } from '../src/components/GuestListModal';
import { useStore } from '../src/store/useStore';
import { PRESET_ETCHINGS } from '../src/presets/presetEtchings';

(globalThis as never as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ host: HTMLElement; root: ReturnType<typeof createRoot> }> = [];

async function mount(node: React.ReactElement): Promise<HTMLElement> {
  const host = window.document.createElement('div');
  window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(node);
  });
  mounted.push({ host, root });
  return host;
}

const origOffsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent');

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      const el = this as HTMLElement;
      if (el.hasAttribute('hidden') || el.style?.display === 'none') return null;
      return window.document.body;
    },
  });
});

afterEach(async () => {
  for (const { host, root } of mounted.splice(0)) {
    await act(async () => root.unmount());
    host.remove();
  }
  useStore.setState({
    isLivingHingeOpen: false,
    isTestGridOpen: false,
    isPerforationOpen: false,
    isRegistrationOpen: false,
    isPackOpen: false,
    isClipArtModalOpen: false,
    ornamentId: null,
  });
  if (origOffsetParent) {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', origOffsetParent);
  }
});

describe('ModalDialog', () => {
  it('renders nothing when isOpen is false and renders accessible dialog when open', async () => {
    const onClose = vi.fn();
    const closedHost = await mount(
      React.createElement(
        ModalDialog,
        { isOpen: false, onClose, ariaLabel: 'Closed modal' },
        React.createElement('button', { type: 'button' }, 'Action'),
      ),
    );
    expect(closedHost.querySelector('[role="dialog"]')).toBeNull();

    const openHost = await mount(
      React.createElement(
        ModalDialog,
        { isOpen: true, onClose, ariaLabelledBy: 'test-title', className: 'max-w-md' },
        React.createElement('h2', { id: 'test-title' }, 'Hello'),
        React.createElement('button', { id: 'inside-btn', type: 'button' }, 'OK'),
      ),
    );
    const dialog = openHost.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.getAttribute('aria-labelledby')).toBe('test-title');
    expect(dialog?.className).toContain('max-w-md');

    // Escape triggers onClose via useDialogA11y
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('applies clean z-index tiers without z-[99999]', async () => {
    const expectedZ = { base: 'z-50', elevated: 'z-[60]', top: 'z-[70]' } as const;
    for (const tier of ['base', 'elevated', 'top'] as const) {
      const host = await mount(
        React.createElement(
          ModalDialog,
          { onClose: vi.fn(), tier, ariaLabel: `Tier ${tier}` },
          React.createElement('button', { type: 'button' }, 'Close'),
        ),
      );
      const backdrop = host.firstElementChild as HTMLElement;
      expect(backdrop.className).toContain(expectedZ[tier]);
      expect(backdrop.className).not.toContain('99999');
    }
  });

  it('respects closeOnBackdrop setting and ignores clicks inside the dialog panel', async () => {
    const onCloseLocked = vi.fn();
    const lockedHost = await mount(
      React.createElement(
        ModalDialog,
        { onClose: onCloseLocked, ariaLabel: 'No backdrop close' },
        React.createElement('button', { id: 'btn-a', type: 'button' }, 'Inside'),
      ),
    );
    await act(async () => {
      (lockedHost.firstElementChild as HTMLElement).click();
    });
    expect(onCloseLocked).not.toHaveBeenCalled();

    const onCloseAllowed = vi.fn();
    const allowedHost = await mount(
      React.createElement(
        ModalDialog,
        { onClose: onCloseAllowed, closeOnBackdrop: true, ariaLabel: 'Backdrop close' },
        React.createElement('button', { id: 'btn-b', type: 'button' }, 'Inside'),
      ),
    );
    // Clicking inside the dialog does NOT close
    await act(async () => {
      allowedHost.querySelector<HTMLButtonElement>('#btn-b')!.click();
    });
    expect(onCloseAllowed).not.toHaveBeenCalled();

    // Clicking the backdrop directly DOES close
    await act(async () => {
      (allowedHost.firstElementChild as HTMLElement).click();
    });
    expect(onCloseAllowed).toHaveBeenCalledTimes(1);
  });

  it('portals into document.body when portal is true', async () => {
    const onClose = vi.fn();
    const host = await mount(
      React.createElement(GuestListModal, {
        isOpen: true,
        onClose,
        userEmail: 'test@example.com',
      }),
    );
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    const portalled = document.body.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="guest-list-modal-title"]');
    expect(portalled).not.toBeNull();
    expect(portalled?.parentElement?.className).toContain('z-[70]');
  });
});

describe('Lazy-mounted closed modals', () => {
  it('do not re-render on document updates while closed', async () => {
    const renders: Record<string, number> = {};
    const onRender = (id: string) => {
      renders[id] = (renders[id] ?? 0) + 1;
    };

    const modals: Array<[string, React.FC]> = [
      ['LivingHingeModal', LivingHingeModal],
      ['MaterialTestModal', MaterialTestModal],
      ['PerforationModal', PerforationModal],
      ['RegistrationModal', RegistrationModal],
      ['PackPartsModal', PackPartsModal],
      ['OrnamentModal', OrnamentModal],
      ['ClipArtModal', ClipArtModal],
    ];

    const host = await mount(
      React.createElement(
        React.Fragment,
        null,
        ...modals.map(([name, Comp]) =>
          React.createElement(
            Profiler,
            { key: name, id: name, onRender },
            React.createElement(Comp),
          ),
        ),
      ),
    );

    expect(host.querySelector('[role="dialog"]')).toBeNull();
    for (const [name] of modals) {
      expect(renders[name]).toBe(1);
    }

    // Simulate document mutations (like 60fps canvas drags)
    const blank = PRESET_ETCHINGS.find((p) => p.id === 'blank')!.doc;
    await act(async () => {
      useStore.getState().setDocument(JSON.parse(JSON.stringify(blank)));
      useStore.getState().setDocument({ ...JSON.parse(JSON.stringify(blank)), name: 'Dragged' });
    });

    // Zero extra renders while closed
    for (const [name] of modals) {
      expect(renders[name]).toBe(1);
    }

    // Opening one mounts its dialog and Escape closes it
    await act(async () => {
      useStore.getState().toggleLivingHingeModal();
    });
    expect(host.querySelector('[role="dialog"][aria-labelledby="living-hinge-modal-title"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(useStore.getState().isLivingHingeOpen).toBe(false);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});
