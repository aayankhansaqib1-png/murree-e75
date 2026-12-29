export interface KeyActionCallbacks {
  onShiftUp: () => void;
  onShiftDown: () => void;
  onRecoverInPlace: () => void; // R = Recover Upright In Place on nearest spline point
  onFullRestart: () => void;    // Shift + R = Full Restart back to Charra Pani start line
  onToggleSpawn: () => void;
  onCycleCamera: () => void;
  onToggleTuning: () => void;
  onToggleWeather: () => void;
  onToggleMute: () => void;
  onAnyInteraction: () => void;
}

export type VirtualControlKey = 'forward' | 'backward' | 'left' | 'right' | 'handbrake';

export class InputManager {
  private readonly pressed = new Set<string>();
  private readonly virtualState: Record<VirtualControlKey, boolean> = {
    forward: false,
    backward: false,
    left: false,
    right: false,
    handbrake: false,
  };
  private virtualThrottle = 0;
  private interacted = false;

  constructor(private readonly actions: KeyActionCallbacks) {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pointerdown', this.onPointerDown, { passive: true });
  }

  private markInteracted(): void {
    if (!this.interacted) {
      this.interacted = true;
    }
    this.actions.onAnyInteraction();
  }

  private onPointerDown = (): void => {
    this.markInteracted();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;

    this.markInteracted();

    const code = e.code;
    if (code === 'Space' || code.startsWith('Arrow')) {
      e.preventDefault();
    }

    const firstPress = !this.pressed.has(code);
    this.pressed.add(code);

    if (!firstPress) return;

    switch (code) {
      case 'KeyE':
        this.actions.onShiftUp();
        break;
      case 'KeyQ':
        this.actions.onShiftDown();
        break;
      case 'KeyR':
        if (e.shiftKey) {
          this.actions.onFullRestart();
        } else {
          this.actions.onRecoverInPlace();
        }
        break;
      case 'KeyU':
        this.actions.onToggleSpawn();
        break;
      case 'KeyC':
        this.actions.onCycleCamera();
        break;
      case 'KeyT':
        this.actions.onToggleTuning();
        break;
      case 'KeyF':
        this.actions.onToggleWeather();
        break;
      case 'KeyM':
        this.actions.onToggleMute();
        break;
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.pressed.delete(e.code);
  };

  private onBlur = (): void => {
    this.pressed.clear();
    this.clearVirtualInputs();
  };

  public setVirtualInput(control: VirtualControlKey, active: boolean): void {
    if (active) {
      this.markInteracted();
    }
    this.virtualState[control] = active;
    if (control === 'forward' && !active) {
      this.virtualThrottle = 0;
    } else if (control === 'forward' && active && this.virtualThrottle <= 0) {
      this.virtualThrottle = 1;
    }
  }

  public setVirtualThrottle(value: number): void {
    const clamped = Math.max(0, Math.min(1, value));
    if (clamped > 0) {
      this.markInteracted();
    }
    this.virtualThrottle = clamped;
    this.virtualState.forward = clamped > 0.001;
  }

  public getThrottle(): number {
    if (this.pressed.has('KeyW') || this.pressed.has('ArrowUp')) {
      return 1.0;
    }
    return this.virtualThrottle;
  }

  public clearVirtualInputs(): void {
    this.virtualState.forward = false;
    this.virtualState.backward = false;
    this.virtualState.left = false;
    this.virtualState.right = false;
    this.virtualState.handbrake = false;
    this.virtualThrottle = 0;
  }

  public isForwardPressed(): boolean {
    return this.getThrottle() > 0.001;
  }

  public isBackwardPressed(): boolean {
    return this.virtualState.backward || this.pressed.has('KeyS') || this.pressed.has('ArrowDown');
  }

  public isLeftPressed(): boolean {
    return this.virtualState.left || this.pressed.has('KeyA') || this.pressed.has('ArrowLeft');
  }

  public isRightPressed(): boolean {
    return this.virtualState.right || this.pressed.has('KeyD') || this.pressed.has('ArrowRight');
  }

  public isHandbrakePressed(): boolean {
    return this.virtualState.handbrake || this.pressed.has('Space');
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('pointerdown', this.onPointerDown);
  }
}
