export type BannerState = 'connecting' | 'connected' | 'closed';

const colours: Record<BannerState, string> = {
  connecting: '#6b5d1f',
  connected: '#1f4f8f',
  closed: '#5a5f69',
};

/** The strip that shows the editor is linked to an AI assistant, with a button to end it. */
export class McpBanner {
  private readonly element: HTMLDivElement;
  private readonly label: HTMLSpanElement;
  private readonly button: HTMLButtonElement;
  private state: BannerState = 'connecting';

  constructor(private readonly onDisconnect: () => void) {
    this.element = document.createElement('div');
    this.element.setAttribute('role', 'status');
    Object.assign(this.element.style, {
      position: 'fixed', left: '50%', bottom: '12px', transform: 'translateX(-50%)', zIndex: '10000',
      display: 'flex', alignItems: 'center', gap: '12px', maxWidth: 'calc(100vw - 32px)', boxSizing: 'border-box',
      padding: '6px 8px 6px 14px', borderRadius: '18px', color: '#fff', font: '13px/1.4 Roboto, "Segoe UI", sans-serif',
      boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)',
    } satisfies Partial<CSSStyleDeclaration>);
    this.label = document.createElement('span');
    this.button = document.createElement('button');
    this.button.type = 'button';
    Object.assign(this.button.style, {
      border: '1px solid rgba(255, 255, 255, 0.6)', borderRadius: '12px', background: 'transparent', color: 'inherit',
      font: 'inherit', padding: '2px 10px', cursor: 'pointer',
    } satisfies Partial<CSSStyleDeclaration>);
    this.button.addEventListener('click', () => {
      if (this.state === 'closed') { this.remove(); } else { this.onDisconnect(); }
    });
    this.element.append(this.label, this.button);
    document.body.appendChild(this.element);
  }

  show(state: BannerState, text: string): void {
    this.state = state;
    this.element.style.background = colours[state];
    this.label.textContent = text;
    this.button.textContent = state === 'closed' ? 'Dismiss' : 'Disconnect';
  }

  remove(): void {
    this.element.remove();
  }
}
