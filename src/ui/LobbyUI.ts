import { RACER_ROSTER } from '../config/raceConfig.ts';
import { SKILL_BY_RACER_ID } from '../config/skills.ts';
import { TRACK_CATALOG, type TrackId } from '../config/tracks.ts';
import type { MatchState, NetRole, PlayerLobbyState } from '../net/Protocol.ts';

function hexToCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface LobbyCallbacks {
  readonly onSoloClick: () => void;
  readonly onCreateRoom: (playerName: string) => Promise<void>;
  readonly onJoinRoom: (roomId: string, playerName: string) => Promise<void>;
  readonly onSelectTrack: (trackId: TrackId) => void;
  readonly onSelectSlot: (slot: number) => void;
  readonly onToggleReady: () => void;
  readonly onStartOnlineRace: () => void;
  readonly onLeaveRoom: () => void;
}

export class LobbyUI {
  private readonly root: HTMLDivElement;
  private readonly menuViewEl: HTMLDivElement;
  private readonly roomViewEl: HTMLDivElement;
  private readonly nameInputEl: HTMLInputElement;
  private readonly roomInputEl: HTMLInputElement;
  private readonly soloBtnEl: HTMLButtonElement;
  private readonly createBtnEl: HTMLButtonElement;
  private readonly joinBtnEl: HTMLButtonElement;
  private readonly menuErrorEl: HTMLDivElement;

  private readonly roleBadgeEl: HTMLElement;
  private readonly roomCodeTextEl: HTMLElement;
  private readonly copyInviteBtnEl: HTMLButtonElement;
  private readonly roomTrackBarEl: HTMLDivElement;
  private readonly slotsGridEl: HTMLDivElement;
  private readonly roomErrorEl: HTMLDivElement;
  private readonly readyBtnEl: HTMLButtonElement;
  private readonly startOnlineBtnEl: HTMLButtonElement;
  private readonly leaveBtnEl: HTMLButtonElement;

  private readonly callbacks: LobbyCallbacks;
  private visible = true;
  private mode: 'menu' | 'room' = 'menu';

  constructor(
    container: HTMLElement,
    initialRoomFromUrl: string,
    callbacks: LobbyCallbacks,
  ) {
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.id = 'lobby-overlay';
    const defaultName = `Racer-${Math.floor(100 + Math.random() * 900)}`;

    this.root.innerHTML = `
      <div class="lobby-panel">
        <div class="lobby-kicker">4-PLAYER WEBRTC KART RACER</div>
        <h1 class="lobby-title">ARCADE GRAND PRIX</h1>

        <div id="lobby-menu-view">
          <label class="lobby-label" for="lobby-name-input">CALLSIGN</label>
          <input id="lobby-name-input" class="lobby-input" type="text" maxlength="16" value="${defaultName}" placeholder="Your name" />

          <div class="lobby-mode-grid">
            <div class="lobby-mode-card">
              <div class="mode-title">Offline Race</div>
              <div class="mode-desc">Instant 3-lap race vs 3 smart AI bots with character select.</div>
              <button type="button" class="lobby-btn primary" id="btn-solo">Solo vs Bots</button>
            </div>

            <div class="lobby-mode-card">
              <div class="mode-title">Host Online Room</div>
              <div class="mode-desc">Create a P2P WebRTC room (up to 4 humans + AI fill) & share invite link.</div>
              <button type="button" class="lobby-btn accent" id="btn-create-room">Create Online Room</button>
            </div>
          </div>

          <div class="lobby-join-bar">
            <input id="lobby-room-input" class="lobby-input" type="text" placeholder="Paste room ID or invite URL (?room=...)" value="${escapeHtml(initialRoomFromUrl)}" />
            <button type="button" class="lobby-btn secondary" id="btn-join-room">Join Room</button>
          </div>
          <div class="lobby-error" id="lobby-menu-error" style="display:none"></div>
        </div>

        <div id="lobby-room-view" style="display:none">
          <div class="room-top-bar">
            <div class="room-meta">
              <span class="room-role-badge" id="room-role-badge">HOST</span>
              <span class="room-code-text" id="room-code-text">Room: ---</span>
            </div>
            <button type="button" class="lobby-btn secondary small" id="btn-copy-invite">Copy Invite Link</button>
          </div>

          <div class="room-track-bar" id="room-track-bar"></div>
          <div class="room-slots-grid" id="room-slots-grid"></div>
          <div class="lobby-error" id="lobby-room-error" style="display:none"></div>

          <div class="room-footer">
            <button type="button" class="lobby-btn ghost" id="btn-leave-room">Leave Room</button>
            <div class="room-footer-right">
              <button type="button" class="lobby-btn secondary" id="btn-ready-toggle">Ready</button>
              <button type="button" class="lobby-btn primary" id="btn-start-online">Start Race</button>
            </div>
          </div>
        </div>
      </div>
    `;
    container.appendChild(this.root);

    this.menuViewEl = this.root.querySelector('#lobby-menu-view')!;
    this.roomViewEl = this.root.querySelector('#lobby-room-view')!;
    this.nameInputEl = this.root.querySelector('#lobby-name-input')!;
    this.roomInputEl = this.root.querySelector('#lobby-room-input')!;
    this.soloBtnEl = this.root.querySelector('#btn-solo')!;
    this.createBtnEl = this.root.querySelector('#btn-create-room')!;
    this.joinBtnEl = this.root.querySelector('#btn-join-room')!;
    this.menuErrorEl = this.root.querySelector('#lobby-menu-error')!;

    this.roleBadgeEl = this.root.querySelector('#room-role-badge')!;
    this.roomCodeTextEl = this.root.querySelector('#room-code-text')!;
    this.copyInviteBtnEl = this.root.querySelector('#btn-copy-invite')!;
    this.roomTrackBarEl = this.root.querySelector('#room-track-bar')!;
    this.slotsGridEl = this.root.querySelector('#room-slots-grid')!;
    this.roomErrorEl = this.root.querySelector('#lobby-room-error')!;
    this.readyBtnEl = this.root.querySelector('#btn-ready-toggle')!;
    this.startOnlineBtnEl = this.root.querySelector('#btn-start-online')!;
    this.leaveBtnEl = this.root.querySelector('#btn-leave-room')!;

    this.soloBtnEl.addEventListener('click', () => {
      this.clearError();
      this.callbacks.onSoloClick();
    });

    this.createBtnEl.addEventListener('click', async () => {
      this.clearError();
      this.setBusy(true);
      try {
        await this.callbacks.onCreateRoom(this.getPlayerName());
      } catch (err) {
        this.showError(err instanceof Error ? err.message : String(err));
      } finally {
        this.setBusy(false);
      }
    });

    this.joinBtnEl.addEventListener('click', async () => {
      const parsed = this.extractRoomId(this.roomInputEl.value);
      if (!parsed) {
        this.showError('Enter a valid Room ID or invite URL.');
        return;
      }
      this.clearError();
      this.setBusy(true);
      try {
        await this.callbacks.onJoinRoom(parsed, this.getPlayerName());
      } catch (err) {
        this.showError(err instanceof Error ? err.message : String(err));
      } finally {
        this.setBusy(false);
      }
    });

    this.readyBtnEl.addEventListener('click', () => {
      this.callbacks.onToggleReady();
    });

    this.startOnlineBtnEl.addEventListener('click', () => {
      this.callbacks.onStartOnlineRace();
    });

    this.leaveBtnEl.addEventListener('click', () => {
      this.callbacks.onLeaveRoom();
    });

    if (initialRoomFromUrl) {
      this.joinBtnEl.focus();
    } else {
      this.soloBtnEl.focus();
    }
  }

  public getPlayerName(): string {
    const clean = this.nameInputEl.value.trim();
    return clean.length > 0 ? clean : 'Racer';
  }

  private extractRoomId(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed.includes('?room=') || trimmed.startsWith('http')) {
      try {
        const u = new URL(trimmed);
        return u.searchParams.get('room') ?? trimmed;
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }

  private setBusy(busy: boolean): void {
    this.soloBtnEl.disabled = busy;
    this.createBtnEl.disabled = busy;
    this.joinBtnEl.disabled = busy;
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public showMenu(): void {
    this.visible = true;
    this.mode = 'menu';
    this.root.style.display = 'flex';
    this.menuViewEl.style.display = 'block';
    this.roomViewEl.style.display = 'none';
    this.clearError();
  }

  public showRoom(role: NetRole, roomId: string, inviteUrl: string): void {
    this.visible = true;
    this.mode = 'room';
    this.root.style.display = 'flex';
    this.menuViewEl.style.display = 'none';
    this.roomViewEl.style.display = 'block';
    this.clearError();

    const isHost = role === 'host';
    this.roleBadgeEl.textContent = isHost ? 'HOST' : 'GUEST';
    this.roleBadgeEl.dataset.role = role;
    this.roomCodeTextEl.textContent = `Room: ${roomId}`;
    this.startOnlineBtnEl.style.display = isHost ? 'inline-flex' : 'none';
    this.readyBtnEl.style.display = isHost ? 'none' : 'inline-flex';

    this.copyInviteBtnEl.onclick = async () => {
      try {
        await navigator.clipboard.writeText(inviteUrl);
        this.copyInviteBtnEl.textContent = 'Copied Invite!';
        setTimeout(() => {
          this.copyInviteBtnEl.textContent = 'Copy Invite Link';
        }, 1600);
      } catch {
        window.prompt('Copy invite link:', inviteUrl);
      }
    };
  }

  public hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  public showError(msg: string): void {
    const el = this.mode === 'menu' ? this.menuErrorEl : this.roomErrorEl;
    el.textContent = msg;
    el.style.display = 'block';
  }

  public clearError(): void {
    this.menuErrorEl.style.display = 'none';
    this.roomErrorEl.style.display = 'none';
  }

  public renderRoomLobby(
    match: MatchState | null,
    players: Readonly<Record<string, PlayerLobbyState>>,
    selfUserId: string,
    role: NetRole,
  ): void {
    const activeTrackId: TrackId = match?.trackId ?? 'sunset_circuit';
    const isHost = role === 'host';

    this.roomTrackBarEl.innerHTML = `
      <div class="room-track-label">TRACK ${isHost ? '(HOST SELECTS)' : '(SYNCED)'}</div>
      <div class="room-track-buttons">
        ${TRACK_CATALOG.map((t) => {
          const active = t.id === activeTrackId;
          return `
            <button type="button" class="room-track-btn ${active ? 'is-selected' : ''}" data-track="${t.id}" ${isHost ? '' : 'disabled'}>
              <span class="track-swatch" style="background:${t.accentColor}"></span>
              <span>${t.name}</span>
              <span class="track-len">${t.lengthLabel}</span>
            </button>
          `;
        }).join('')}
      </div>
    `;
    if (isHost) {
      const tBtns = this.roomTrackBarEl.querySelectorAll<HTMLButtonElement>('.room-track-btn');
      for (const tb of tBtns) {
        tb.addEventListener('click', () => {
          const tid = (tb.dataset.track ?? 'sunset_circuit') as TrackId;
          this.callbacks.onSelectTrack(tid);
        });
      }
    }

    const slots = match?.slots ?? RACER_ROSTER.map((r, idx) => ({
      slot: idx,
      racerId: r.id,
      userId: null,
      displayName: `${r.name} (Bot)`,
      isBot: true,
    }));

    const selfPlayer = players[selfUserId];
    if (role === 'guest' && selfPlayer) {
      this.readyBtnEl.textContent = selfPlayer.ready ? 'Ready ✓' : 'Set Ready';
      this.readyBtnEl.classList.toggle('primary', selfPlayer.ready);
      this.readyBtnEl.classList.toggle('secondary', !selfPlayer.ready);
    }

    this.slotsGridEl.innerHTML = slots
      .map((slotEntry) => {
        const racer = RACER_ROSTER[slotEntry.slot];
        const skill = SKILL_BY_RACER_ID[racer.id];
        const isSelf = slotEntry.userId === selfUserId;
        const occupant = slotEntry.userId ? players[slotEntry.userId] : undefined;
        const occupantLabel = isSelf
          ? `${escapeHtml(slotEntry.displayName)} (YOU)`
          : slotEntry.userId
            ? `${escapeHtml(slotEntry.displayName)}${occupant?.ready ? ' ✓' : ''}`
            : 'AI Bot';
        const isTakenByOther = Boolean(slotEntry.userId && !isSelf);

        return `
          <div class="room-slot-card ${isSelf ? 'is-self' : ''} ${slotEntry.isBot ? 'is-bot' : ''}">
            <div class="slot-header">
              <span class="char-swatch" style="background:${hexToCss(racer.colorHex)}"></span>
              <span class="slot-char">${racer.name}</span>
              <span class="slot-skill" style="color:${skill.accentCss}">${skill.name}</span>
            </div>
            <div class="slot-occupant">${occupantLabel}</div>
            <button type="button" class="slot-claim-btn" data-slot="${slotEntry.slot}" ${isSelf || isTakenByOther ? 'disabled' : ''}>
              ${isSelf ? 'Selected' : isTakenByOther ? 'Taken' : 'Select Racer'}
            </button>
          </div>
        `;
      })
      .join('');

    const claimBtns = this.slotsGridEl.querySelectorAll<HTMLButtonElement>('.slot-claim-btn');
    for (const btn of claimBtns) {
      btn.addEventListener('click', () => {
        const slot = Number(btn.dataset.slot ?? '0');
        this.callbacks.onSelectSlot(slot);
      });
    }
  }

  public dispose(): void {
    this.root.remove();
  }
}
