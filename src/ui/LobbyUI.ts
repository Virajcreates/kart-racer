import type { AudioEngine } from '../audio/AudioEngine.ts';
import {
  characterIdFromRacerId,
  DEFAULT_LINEUP,
  RACER_BY_CHARACTER_ID,
  RACER_ROSTER,
  type CharacterId,
} from '../config/raceConfig.ts';
import type { SettingsStore } from '../config/settings.ts';
import { SKILL_BY_RACER_ID } from '../config/skills.ts';
import { TRACK_CATALOG, TRACKS_BY_ID, type TrackId } from '../config/tracks.ts';
import type { MatchMode, MatchState, NetRole, PlayerLobbyState } from '../net/Protocol.ts';
import {
  TOURNAMENT_CALENDAR,
  type TournamentRuleset,
} from '../sim/TournamentSim.ts';
import { getSkillIconSvg, UI_ICONS } from './icons.ts';
import {
  moveFocusInContainer,
  wireHoverSound,
  type GameScreen,
  type UiNavAction,
} from './ScreenManager.ts';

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
  readonly onBackToTitle: () => void;
  readonly onCreateRoom: (playerName: string) => Promise<void>;
  readonly onJoinRoom: (roomId: string, playerName: string) => Promise<void>;
  readonly onSelectMatchMode: (mode: MatchMode) => void;
  readonly onSelectTournamentRuleset: (ruleset: TournamentRuleset) => void;
  readonly onSelectTrack: (trackId: TrackId) => void;
  readonly onSelectCharacter: (characterId: CharacterId) => void;
  readonly onToggleReady: () => void;
  readonly onStartOnlineRace: () => void;
  readonly onLeaveRoom: () => void;
}

export class LobbyUI implements GameScreen {
  public readonly id = 'ONLINE_LOBBY' as const;

  private readonly root: HTMLDivElement;
  private readonly backToTitleBtn: HTMLButtonElement;
  private readonly menuViewEl: HTMLDivElement;
  private readonly roomViewEl: HTMLDivElement;
  private readonly nameInputEl: HTMLInputElement;
  private readonly roomInputEl: HTMLInputElement;
  private readonly createBtnEl: HTMLButtonElement;
  private readonly joinBtnEl: HTMLButtonElement;
  private readonly menuErrorEl: HTMLDivElement;

  private readonly roleBadgeEl: HTMLElement;
  private readonly roomCodeTextEl: HTMLElement;
  private readonly copyInviteBtnEl: HTMLButtonElement;
  private readonly roomModeBarEl: HTMLDivElement;
  private readonly roomTrackBarEl: HTMLDivElement;
  private readonly charPickerBarEl: HTMLDivElement;
  private readonly slotsGridEl: HTMLDivElement;
  private readonly roomErrorEl: HTMLDivElement;
  private readonly readyBtnEl: HTMLButtonElement;
  private readonly startOnlineBtnEl: HTMLButtonElement;
  private readonly leaveBtnEl: HTMLButtonElement;

  private readonly audio: AudioEngine;
  private readonly settingsStore: SettingsStore;
  private readonly callbacks: LobbyCallbacks;
  private visible = false;
  private mode: 'menu' | 'room' = 'menu';
  private pendingCharacterClaim: CharacterId | null = null;
  private pendingClaimAtMs = 0;

  constructor(
    container: HTMLElement,
    initialRoomFromUrl: string,
    audio: AudioEngine,
    settingsStore: SettingsStore,
    callbacks: LobbyCallbacks,
  ) {
    this.audio = audio;
    this.settingsStore = settingsStore;
    this.callbacks = callbacks;

    this.root = document.createElement('div');
    this.root.id = 'lobby-overlay';
    this.root.className = 'arcade-overlay-left';
    this.root.style.display = 'none';
    const defaultName = settingsStore.get().playerName;

    this.root.innerHTML = `
      <div class="arcade-sheet lobby-sheet">
        <header class="sheet-header">
          <div class="sheet-title-wrap">
            <div class="sheet-checker" aria-hidden="true"></div>
            <h2 class="sheet-title">${UI_ICONS.multiplayer} P2P MULTIPLAYER</h2>
          </div>
          <button type="button" class="arcade-back-btn" id="lobby-back-btn">
            <span>${UI_ICONS.back} BACK <kbd>ESC</kbd></span>
          </button>
        </header>

        <div id="lobby-menu-view">
          <div class="setup-section-label">DRIVER CALLSIGN</div>
          <input id="lobby-name-input" class="arcade-text-input lobby-input" type="text" maxlength="16" value="${escapeHtml(defaultName)}" placeholder="Your callsign" />

          <div class="lobby-hub-grid">
            <div class="lobby-hub-card">
              <div class="lobby-hub-head">HOST NEW ROOM</div>
              <div class="lobby-hub-desc">Create a serverless 4-player WebRTC Grand Prix room with automatic AI bot fill and shareable invite link.</div>
              <button type="button" class="gp-hero-btn" id="btn-create-room"><span>CREATE ROOM</span></button>
            </div>

            <div class="lobby-hub-card">
              <div class="lobby-hub-head">JOIN BY CODE OR INVITE</div>
              <div class="lobby-hub-desc">Paste a short room code or full <code>?room=...</code> invite URL from the host.</div>
              <div class="lobby-join-bar">
                <input id="lobby-room-input" class="arcade-text-input lobby-input" type="text" placeholder="Room ID or ?room=..." value="${escapeHtml(initialRoomFromUrl)}" />
                <button type="button" class="gp-action-btn is-cyan" id="btn-join-room"><span>JOIN</span></button>
              </div>
            </div>
          </div>

          <div class="lobby-error" id="lobby-menu-error" style="display:none"></div>
        </div>

        <div id="lobby-room-view" style="display:none">
          <div class="room-top-bar">
            <div class="room-meta">
              <span class="room-role-badge" id="room-role-badge">HOST</span>
              <span class="room-code-text" id="room-code-text">ROOM: ---</span>
            </div>
            <button type="button" class="gp-action-btn small" id="btn-copy-invite"><span>COPY INVITE LINK</span></button>
          </div>

          <div class="room-mode-bar" id="room-mode-bar"></div>
          <div class="room-track-bar" id="room-track-bar"></div>
          <div class="lobby-char-bar" id="lobby-char-bar"></div>
          <div class="room-slots-grid" id="room-slots-grid"></div>
          <div class="lobby-error" id="lobby-room-error" style="display:none"></div>

          <div class="room-footer">
            <button type="button" class="gp-action-btn is-danger" id="btn-leave-room"><span>LEAVE ROOM</span></button>
            <div class="room-footer-right">
              <button type="button" class="gp-action-btn is-cyan" id="btn-ready-toggle"><span>READY</span></button>
              <button type="button" class="gp-hero-btn" id="btn-start-online"><span>${UI_ICONS.flag} START RACE</span></button>
            </div>
          </div>
        </div>
      </div>
    `;
    container.appendChild(this.root);

    this.backToTitleBtn = this.root.querySelector('#lobby-back-btn')!;
    this.menuViewEl = this.root.querySelector('#lobby-menu-view')!;
    this.roomViewEl = this.root.querySelector('#lobby-room-view')!;
    this.nameInputEl = this.root.querySelector('#lobby-name-input')!;
    this.roomInputEl = this.root.querySelector('#lobby-room-input')!;
    this.createBtnEl = this.root.querySelector('#btn-create-room')!;
    this.joinBtnEl = this.root.querySelector('#btn-join-room')!;
    this.menuErrorEl = this.root.querySelector('#lobby-menu-error')!;

    this.roleBadgeEl = this.root.querySelector('#room-role-badge')!;
    this.roomCodeTextEl = this.root.querySelector('#room-code-text')!;
    this.copyInviteBtnEl = this.root.querySelector('#btn-copy-invite')!;
    this.roomModeBarEl = this.root.querySelector('#room-mode-bar')!;
    this.roomTrackBarEl = this.root.querySelector('#room-track-bar')!;
    this.charPickerBarEl = this.root.querySelector('#lobby-char-bar')!;
    this.slotsGridEl = this.root.querySelector('#room-slots-grid')!;
    this.roomErrorEl = this.root.querySelector('#lobby-room-error')!;
    this.readyBtnEl = this.root.querySelector('#btn-ready-toggle')!;
    this.startOnlineBtnEl = this.root.querySelector('#btn-start-online')!;
    this.leaveBtnEl = this.root.querySelector('#btn-leave-room')!;

    wireHoverSound(this.root, this.audio);

    this.nameInputEl.addEventListener('change', () => {
      this.settingsStore.update({ playerName: this.nameInputEl.value });
    });

    this.backToTitleBtn.addEventListener('click', () => {
      this.audio.playUiCancel();
      if (this.mode === 'room') {
        this.callbacks.onLeaveRoom();
      } else {
        this.callbacks.onBackToTitle();
      }
    });

    this.createBtnEl.addEventListener('click', async () => {
      this.clearError();
      this.audio.playUiConfirm();
      this.settingsStore.update({ playerName: this.getPlayerName() });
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
        this.audio.playUiCancel();
        this.showError('Enter a valid Room ID or invite URL.');
        return;
      }
      this.clearError();
      this.audio.playUiConfirm();
      this.settingsStore.update({ playerName: this.getPlayerName() });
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
      this.audio.playUiToggle();
      this.callbacks.onToggleReady();
    });

    this.startOnlineBtnEl.addEventListener('click', () => {
      this.audio.playUiConfirm();
      this.callbacks.onStartOnlineRace();
    });

    this.leaveBtnEl.addEventListener('click', () => {
      this.audio.playUiCancel();
      this.callbacks.onLeaveRoom();
    });
  }

  public getPlayerName(): string {
    const clean = this.nameInputEl.value.trim();
    return clean.length > 0 ? clean : this.settingsStore.get().playerName;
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
    this.createBtnEl.disabled = busy;
    this.joinBtnEl.disabled = busy;
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public onEnter(): void {
    this.nameInputEl.value = this.settingsStore.get().playerName;
    this.visible = true;
    this.root.style.display = 'flex';
    if (this.mode === 'menu') {
      if (this.roomInputEl.value.trim()) {
        this.joinBtnEl.focus();
      } else {
        this.createBtnEl.focus();
      }
    }
  }

  public onExit(): void {
    this.visible = false;
    this.pendingCharacterClaim = null;
    this.root.style.display = 'none';
  }

  public showMenu(): void {
    this.visible = true;
    this.mode = 'menu';
    this.pendingCharacterClaim = null;
    this.nameInputEl.value = this.settingsStore.get().playerName;
    this.root.style.display = 'flex';
    this.menuViewEl.style.display = 'block';
    this.roomViewEl.style.display = 'none';
    this.clearError();
    if (this.roomInputEl.value.trim()) {
      this.joinBtnEl.focus();
    } else {
      this.createBtnEl.focus();
    }
  }

  public showRoom(role: NetRole, roomId: string, inviteUrl: string): void {
    this.visible = true;
    this.mode = 'room';
    this.pendingCharacterClaim = null;
    this.root.style.display = 'flex';
    this.menuViewEl.style.display = 'none';
    this.roomViewEl.style.display = 'block';
    this.clearError();

    const isHost = role === 'host';
    this.roleBadgeEl.textContent = isHost ? 'HOST' : 'GUEST';
    this.roleBadgeEl.dataset.role = role;
    this.roomCodeTextEl.textContent = `ROOM: ${roomId}`;
    this.startOnlineBtnEl.style.display = isHost ? 'inline-flex' : 'none';
    this.readyBtnEl.style.display = isHost ? 'none' : 'inline-flex';

    this.copyInviteBtnEl.onclick = async () => {
      this.audio.playUiConfirm();
      try {
        await navigator.clipboard.writeText(inviteUrl);
        this.copyInviteBtnEl.innerHTML = '<span>COPIED INVITE!</span>';
        setTimeout(() => {
          this.copyInviteBtnEl.innerHTML = '<span>COPY INVITE LINK</span>';
        }, 1600);
      } catch {
        window.prompt('Copy invite link:', inviteUrl);
      }
    };
  }

  public hide(): void {
    this.onExit();
  }

  public showError(msg: string, isWarning = false): void {
    const el = this.mode === 'menu' ? this.menuErrorEl : this.roomErrorEl;
    el.textContent = msg;
    el.classList.toggle('is-warning', isWarning);
    el.style.display = 'block';
  }

  public clearError(): void {
    this.menuErrorEl.classList.remove('is-warning');
    this.roomErrorEl.classList.remove('is-warning');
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
    const matchMode: MatchMode = match?.matchMode ?? 'single';
    const tournamentRuleset: TournamentRuleset = match?.tournamentRuleset ?? 'skills';
    const isHost = role === 'host';

    this.roomModeBarEl.innerHTML = `
      <div class="setup-section-label">MATCH FORMAT ${isHost ? '(HOST SELECTS)' : '(SYNCED BY HOST)'}</div>
      <div class="room-mode-toggle">
        <button type="button" class="room-mode-btn ${matchMode === 'single' ? 'is-selected' : ''}" data-mode="single" ${isHost ? '' : 'disabled'}>
          <span>SINGLE RACE</span>
        </button>
        <button type="button" class="room-mode-btn is-champ-mode ${matchMode === 'tournament' ? 'is-selected' : ''}" data-mode="tournament" ${isHost ? '' : 'disabled'}>
          <span>${UI_ICONS.trophy} F1 CHAMPIONSHIP (5 ROUNDS)</span>
        </button>
      </div>
    `;
    if (isHost) {
      const mBtns = this.roomModeBarEl.querySelectorAll<HTMLButtonElement>('.room-mode-btn');
      for (const mb of mBtns) {
        mb.addEventListener('click', () => {
          this.audio.playUiToggle();
          const nextMode = (mb.dataset.mode === 'tournament' ? 'tournament' : 'single') as MatchMode;
          this.callbacks.onSelectMatchMode(nextMode);
        });
      }
    }

    if (matchMode === 'tournament') {
      const calendarHtml = TOURNAMENT_CALENDAR.map((round) => {
        const tMeta = TRACKS_BY_ID[round.trackId];
        return `
          <div class="champ-cal-chip is-compact" style="--track-accent:${tMeta.accentColor}">
            <span class="champ-cal-round">R${round.roundNumber}</span>
            <span class="champ-cal-name">${tMeta.name.toUpperCase()}</span>
          </div>
        `;
      }).join('');

      this.roomTrackBarEl.innerHTML = `
        <div class="setup-section-label">5-ROUND SEASON CALENDAR (25-18-15-12 +1 FL)</div>
        <div class="champ-calendar-strip is-compact">${calendarHtml}</div>
        <div class="setup-section-label">CHAMPIONSHIP RULESET ${isHost ? '(HOST SELECTS)' : '(SYNCED BY HOST)'}</div>
        <div class="champ-ruleset-grid is-compact">
          <button type="button" class="champ-rule-btn ${tournamentRuleset === 'skills' ? 'is-selected' : ''}" data-ruleset="skills" ${isHost ? '' : 'disabled'}>
            <span class="champ-rule-inner">
              <span class="champ-rule-title">COMBAT GP (SKILLS ON)</span>
              <span class="champ-rule-sub">All Abilities + Energy Pads Active</span>
            </span>
          </button>
          <button type="button" class="champ-rule-btn ${tournamentRuleset === 'no_skills' ? 'is-selected' : ''}" data-ruleset="no_skills" ${isHost ? '' : 'disabled'}>
            <span class="champ-rule-inner">
              <span class="champ-rule-title">PURE GP (SKILLS OFF)</span>
              <span class="champ-rule-sub">Pure F1 Driving — No Abilities</span>
            </span>
          </button>
        </div>
      `;
      if (isHost) {
        const rBtns = this.roomTrackBarEl.querySelectorAll<HTMLButtonElement>('.champ-rule-btn');
        for (const rb of rBtns) {
          rb.addEventListener('click', () => {
            this.audio.playUiToggle();
            const nextRules = (rb.dataset.ruleset === 'no_skills' ? 'no_skills' : 'skills') as TournamentRuleset;
            this.callbacks.onSelectTournamentRuleset(nextRules);
          });
        }
      }
      this.startOnlineBtnEl.classList.add('is-champ');
      this.startOnlineBtnEl.innerHTML = `<span>${UI_ICONS.flag} START CHAMPIONSHIP (R1/5)</span>`;
    } else {
      this.roomTrackBarEl.innerHTML = `
        <div class="setup-section-label">CIRCUIT ${isHost ? '(HOST SELECTS)' : '(SYNCED BY HOST)'}</div>
        <div class="room-track-buttons">
          ${TRACK_CATALOG.map((t) => {
            const active = t.id === activeTrackId;
            return `
              <button type="button" class="gp-track-card compact ${active ? 'is-selected' : ''}" data-track="${t.id}" style="--track-accent:${t.accentColor}" ${isHost ? '' : 'disabled'}>
                <span class="gp-track-inner">
                  <span class="gp-track-top">
                    <span class="gp-swatch" style="background:${t.accentColor}"></span>
                    <span class="gp-track-name">${t.name.toUpperCase()}</span>
                    <span class="gp-track-len">${t.lengthLabel}</span>
                  </span>
                </span>
              </button>
            `;
          }).join('')}
        </div>
      `;
      if (isHost) {
        const tBtns = this.roomTrackBarEl.querySelectorAll<HTMLButtonElement>('.gp-track-card');
        for (const tb of tBtns) {
          tb.addEventListener('click', () => {
            this.audio.playUiToggle();
            const tid = (tb.dataset.track ?? 'sunset_circuit') as TrackId;
            this.callbacks.onSelectTrack(tid);
          });
        }
      }
      this.startOnlineBtnEl.classList.remove('is-champ');
      this.startOnlineBtnEl.innerHTML = `<span>${UI_ICONS.flag} START RACE</span>`;
    }

    const seats =
      match?.seats && match.seats.length > 0
        ? match.seats
        : (match?.slots ??
            DEFAULT_LINEUP.map((cid, idx) => {
              const r = RACER_BY_CHARACTER_ID[cid];
              return {
                slot: idx,
                characterId: cid,
                racerId: r.id,
                userId: null,
                displayName: `${r.name} (Bot)`,
                isBot: true,
              };
            })).map((s, idx) => ({
            slot: s.slot,
            characterId: s.characterId ?? characterIdFromRacerId(s.racerId),
            userId: s.userId,
            name: s.displayName,
            isHost: !s.isBot && idx === 0,
            connected: !s.isBot && Boolean(s.userId),
          }));

    const selfPlayer = players[selfUserId];
    if (role === 'guest' && selfPlayer) {
      this.readyBtnEl.innerHTML = `<span>${selfPlayer.ready ? 'READY ✓' : 'SET READY'}</span>`;
      this.readyBtnEl.classList.toggle('is-ready-active', selfPlayer.ready);
    }

    const selfSeat = seats.find((s) => s.userId === selfUserId && s.connected);
    const confirmedSelfCharId: CharacterId =
      selfSeat?.characterId ?? selfPlayer?.characterId ?? 'apex';

    const claimedByOther = new Map<CharacterId, string>();
    for (const s of seats) {
      if (s.connected && s.userId && s.userId !== selfUserId) {
        claimedByOther.set(s.characterId, s.name);
      }
    }

    if (
      this.pendingCharacterClaim &&
      (confirmedSelfCharId === this.pendingCharacterClaim ||
        claimedByOther.has(this.pendingCharacterClaim) ||
        performance.now() - this.pendingClaimAtMs > 1800)
    ) {
      this.pendingCharacterClaim = null;
    }

    const effectiveSelfCharId = this.pendingCharacterClaim ?? confirmedSelfCharId;

    this.charPickerBarEl.innerHTML = `
      <div class="setup-section-label">SELECT YOUR RACER (5 ROSTER &rarr; 4 GRID SEATS)</div>
      <div class="lobby-char-picker">
        ${RACER_ROSTER.map((r) => {
          const skill = SKILL_BY_RACER_ID[r.id];
          const colorCss = hexToCss(r.colorHex);
          const isMine = r.characterId === effectiveSelfCharId;
          const isPending =
            this.pendingCharacterClaim === r.characterId &&
            confirmedSelfCharId !== r.characterId;
          const ownerName = claimedByOther.get(r.characterId);
          const isTaken = Boolean(ownerName);
          return `
            <button type="button" class="lobby-char-pill ${isMine ? 'is-selected' : ''} ${isPending ? 'is-pending' : ''} ${isTaken ? 'is-taken' : ''}" data-char="${r.characterId}" style="--racer-accent:${colorCss}" ${isMine || isTaken ? 'disabled' : ''}>
              <span class="lobby-pill-inner">
                <span class="gp-swatch" style="background:${colorCss}"></span>
                <span class="lobby-pill-name">${r.name.toUpperCase()}</span>
                <span class="lobby-pill-skill" style="color:${skill.accentCss}">${getSkillIconSvg(skill.id, 13)}</span>
              </span>
            </button>
          `;
        }).join('')}
      </div>
    `;
    const charBtns = this.charPickerBarEl.querySelectorAll<HTMLButtonElement>('.lobby-char-pill');
    for (const cb of charBtns) {
      cb.addEventListener('click', () => {
        this.audio.playUiToggle();
        const cid = (cb.dataset.char ?? 'apex') as CharacterId;
        this.pendingCharacterClaim = cid;
        this.pendingClaimAtMs = performance.now();
        for (const otherBtn of charBtns) {
          otherBtn.classList.toggle('is-selected', otherBtn === cb);
        }
        this.callbacks.onSelectCharacter(cid);
      });
    }

    this.slotsGridEl.innerHTML = seats
      .map((seatEntry) => {
        const cid = seatEntry.characterId;
        const racer = RACER_BY_CHARACTER_ID[cid] ?? RACER_ROSTER[0];
        const skill = SKILL_BY_RACER_ID[racer.id];
        const colorCss = hexToCss(racer.colorHex);
        const isSelf = Boolean(seatEntry.userId && seatEntry.userId === selfUserId && seatEntry.connected);
        const occupant = seatEntry.userId ? players[seatEntry.userId] : undefined;
        const isBot = !seatEntry.connected || !seatEntry.userId;
        const roleTag = isBot
          ? '<span class="slot-role-badge is-bot">AI BOT</span>'
          : seatEntry.isHost
            ? '<span class="slot-role-badge is-host">HOST</span>'
            : isSelf
              ? '<span class="slot-role-badge is-self">YOU</span>'
              : `<span class="slot-role-badge is-guest">${occupant?.ready ? 'READY' : 'GUEST'}</span>`;

        const occupantLabel = isSelf
          ? escapeHtml(seatEntry.name)
          : seatEntry.userId && seatEntry.connected
            ? escapeHtml(seatEntry.name)
            : 'AI Bot Driver';
        const isTakenByOther = Boolean(seatEntry.userId && seatEntry.connected && !isSelf);

        return `
          <div class="room-slot-card ${isSelf ? 'is-self' : ''} ${isBot ? 'is-bot' : ''}" style="--racer-accent:${colorCss}">
            <div class="slot-header">
              <span class="gp-swatch" style="background:${colorCss}"></span>
              <span class="slot-char">${racer.name.toUpperCase()}</span>
              ${roleTag}
            </div>
            <div class="slot-skill-row" style="color:${skill.accentCss}">
              ${getSkillIconSvg(skill.id, 13)}
              <span>${skill.name.toUpperCase()}</span>
            </div>
            <div class="slot-occupant">${occupantLabel}</div>
            <button type="button" class="slot-claim-btn" data-char="${racer.characterId}" ${isSelf || isTakenByOther ? 'disabled' : ''}>
              <span>${isSelf ? 'YOUR KART' : isTakenByOther ? 'HUMAN' : 'SWAP TO SEAT'}</span>
            </button>
          </div>
        `;
      })
      .join('');

    const claimBtns = this.slotsGridEl.querySelectorAll<HTMLButtonElement>('.slot-claim-btn');
    for (const btn of claimBtns) {
      btn.addEventListener('click', () => {
        this.audio.playUiToggle();
        const cid = (btn.dataset.char ?? 'apex') as CharacterId;
        this.pendingCharacterClaim = cid;
        this.pendingClaimAtMs = performance.now();
        this.callbacks.onSelectCharacter(cid);
      });
    }
  }

  public handleNavAction(action: UiNavAction): boolean {
    if (action === 'cancel') {
      this.audio.playUiCancel();
      if (this.mode === 'room') {
        this.callbacks.onLeaveRoom();
      } else {
        this.callbacks.onBackToTitle();
      }
      return true;
    }
    if (action === 'up' || action === 'down' || action === 'left' || action === 'right') {
      return moveFocusInContainer(this.root, action);
    }
    return false;
  }

  public dispose(): void {
    this.root.remove();
  }
}
