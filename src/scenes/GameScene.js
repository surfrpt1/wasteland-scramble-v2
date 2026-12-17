import Phaser from 'phaser';
import { GAME_CONFIG, PLAYER_CONFIG, COLORS, WEAPON_CONFIG, BOT_CONFIG, RAD_CONFIG, CRAFT_CONFIG } from '../utils/constants.js';
import { Player } from '../entities/Player.js';
import { Bot } from '../entities/Bot.js';
import { RemotePlayer } from '../entities/RemotePlayer.js';
import { WeaponSystem } from '../entities/Weapon.js';
import { TouchControls } from '../entities/TouchControls.js';
import { CraftingSystem } from '../systems/CraftingSystem.js';
import { NetClient } from '../net/NetClient.js';
import { JUNKYARD_MAP, buildMap, buildRadZones, buildPickups, buildDecor } from '../maps/junkyard.js';

// True if the segment (ax,ay)-(bx,by) intersects the axis-aligned rect (rx,ry,rw,rh).
// Uses Liang-Barsky clipping; used for deterministic bullet-surface contact so a
// Pipe Bomb explodes exactly at the point it touches a solid surface.
function segRect(ax, ay, bx, by, rx, ry, rw, rh) {
    const dx = bx - ax;
    const dy = by - ay;
    let t0 = 0;
    let t1 = 1;
    const p = [-dx, dx, -dy, dy];
    const q = [ax - rx, rx + rw - ax, ay - ry, ry + rh - ay];
    for (let i = 0; i < 4; i++) {
        if (p[i] === 0) {
            if (q[i] < 0) return false;
        } else {
            const r = q[i] / p[i];
            if (p[i] < 0) {
                if (r > t1) return false;
                if (r > t0) t0 = r;
            } else {
                if (r < t0) return false;
                if (r < t1) t1 = r;
            }
        }
    }
    return t0 <= t1;
}

export class GameScene extends Phaser.Scene {
    constructor() {
        super({ key: 'GameScene' });
    }

    init(data) {
        this.gameMode = data.mode || 'practice';
        this.initRoomName = data.roomName || null;
        this.initGameDuration = data.gameDuration || 0;
        this.lastStateSend = 0;
        this.localBlasts = [];
        this.matchOver = false;
        this.isPaused = false;
        this.pauseUI = null;
        this.feedEntries = [];
        this._lastDmgFlash = 0;
        this.isStorming = false;
        this.stormMotes = [];
        this.stormPulse = null;
        this.nextLightningAt = 0;
        this.gameStartTime = null;
    }

    create() {
        this.weaponConfigs = WEAPON_CONFIG;
        this.mapData = JUNKYARD_MAP;
        this.cameras.main.setBounds(0, 0, this.mapData.width * 32, this.mapData.height * 32);
        this.physics.world.setBounds(0, 0, this.mapData.width * 32, this.mapData.height * 32);
        this.cameras.main.setBackgroundColor(COLORS.BACKGROUND);

        // Build world
        const built = buildMap(this, this.mapData);
        this.platforms = built.platforms;
        this.solidObstacles = built.obstacles;
        this.radZones = buildRadZones(this, this.mapData);
        this.pickups = buildPickups(this, this.mapData, { online: this.gameMode === 'online' });
        buildDecor(this, this.mapData);

        this.createBackground();
        this.createEffects();

        // Players
        this.players = [];
        this.weapons = [];
        this.scores = {}; // kills per playerId (practice/ffa local scoreboard)
        this.createPlayers();
        for (const p of this.players) this.scores[p.playerId] = 0;

        // --- COLLIDERS ---
        for (const player of this.players) {
            this.physics.add.collider(player.sprite, this.platforms);
            this.physics.add.collider(player.sprite, this.solidObstacles);
        }
        for (let i = 0; i < this.players.length; i++) {
            for (let j = i + 1; j < this.players.length; j++) {
                this.physics.add.collider(this.players[i].sprite, this.players[j].sprite);
            }
        }

        // Solid bounding rects (platforms + obstacles) used for the manual,
        // deterministic bullet-surface contact check (see resolveBulletContacts).
        // Projectiles do NOT collide via arcade physics - they are resolved
        // manually each frame so a bomb explodes exactly where it visibly lands,
        // only on contact with a player or solid surface (never in mid-air and
        // never displaced by a bouncy arcade collider).
        this.solidRects = [];
        for (const g of [this.platforms, this.solidObstacles]) {
            g.getChildren().forEach((tile) => {
                if (tile && tile.body) {
                    this.solidRects.push({ x: tile.body.x, y: tile.body.y, w: tile.body.width, h: tile.body.height });
                }
            });
        }

        // Every player (human + bots) can grab pickups. Radiation is handled in
        // update() with delta-time so it is framerate independent.
        for (const player of this.players) {
            this.physics.add.overlap(player.sprite, this.pickups, (sprite, pickup) => {
                this.collectPickup(player, pickup);
            });
        }

        // Input
        this.cursors = this.input.keyboard.addKeys({
            up: Phaser.Input.Keyboard.KeyCodes.W,
            down: Phaser.Input.Keyboard.KeyCodes.S,
            left: Phaser.Input.Keyboard.KeyCodes.A,
            right: Phaser.Input.Keyboard.KeyCodes.D,
            jump: Phaser.Input.Keyboard.KeyCodes.SPACE,
            slide: Phaser.Input.Keyboard.KeyCodes.SHIFT,
            wallCling: Phaser.Input.Keyboard.KeyCodes.Q,
            weapon1: Phaser.Input.Keyboard.KeyCodes.ONE,
            weapon2: Phaser.Input.Keyboard.KeyCodes.TWO,
            weapon3: Phaser.Input.Keyboard.KeyCodes.THREE,
            weapon4: Phaser.Input.Keyboard.KeyCodes.FOUR,
            reload: Phaser.Input.Keyboard.KeyCodes.R,
            esc: Phaser.Input.Keyboard.KeyCodes.ESC,
        });

        // UI
        this.createUI();
        this.crafting = new CraftingSystem(this);

        // Touch / on-screen controls
        this.touchControls = new TouchControls(this);
        window.__ws = this.touchControls;
        this.touchControls.onExit = () => this.scene.start('MenuScene');

        // M key toggles all sound
        const muteKey = this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.M);
        muteKey.on('down', () => {
            const audio = this.registry.get('sound');
            if (audio) {
                this.setSoundEnabled(!audio.enabled);
                const msg = audio.enabled ? 'SOUND ON' : 'SOUND OFF';
                if (this.killFeed) this.showKillFeedText(msg);
            }
        });

        // ESC opens the pause / quit menu instead of instantly abandoning the match.
        this.input.keyboard.on('keydown-ESC', () => {
            if (this.crafting && this.crafting.isOpen) {
                this.crafting.close();
                return;
            }
            this.togglePause();
        });

        this.events.on('playerDied', (player, cause) => {
            if (player.sprite) this.spawnDeathBurst(player.sprite.x, player.sprite.y);
            if (this.crafting && player === this.players[0]) this.crafting.close();
            if (this.gameMode !== 'online') {
                this.showKillFeed(player, cause);
                // Credit the actual shooter when known (tracked via lastHitFrom
                // when a bullet/explosion lands). Radiation/env deaths award no kill.
                if (cause === 'combat' && player.lastHitFrom !== undefined) {
                    const killerIdx = player.lastHitFrom;
                    this.scores[killerIdx] = (this.scores[killerIdx] || 0) + 1;
                    this.refreshScoreboard();
                    if (killerIdx === 0) {
                        const audio = this.registry.get('sound');
                        if (audio) audio.killConfirm();
                        if (this.crafting) this.crafting.addScrap(CRAFT_CONFIG.SCRAP_PER_KILL);
                    }
                }
            }
        });

        this.gameTime = 0;

        // Online mode time tracking. NOTE: setupNet() (called via
        // createPlayers() above) already populated gameDuration/gameStartTime
        // from the waiting room for online mode, so don't clobber them here.
        this.matchEndTime = null;
        this.matchStartTime = null;
        if (this.gameMode !== 'online') {
            this.gameDuration = 0;
            this.gameStartTime = null;
        }

        // Local mode: set up countdown timer from scene data
        if (this.gameMode !== 'online' && this.initGameDuration > 0) {
            this.gameDuration = this.initGameDuration;
            this.gameStartTime = Date.now();
        }

        // Camera follow player 0
        this.cameras.main.startFollow(this.players[0].sprite, true, 0.08, 0.08);
    }

    createPlayers() {
        const spawns = this.mapData.spawnPoints;

        this.players.push(new Player(this, spawns[0].x, spawns[0].y, 0));
        this.weapons.push(new WeaponSystem(this));

        const bots = BOT_CONFIG[this.gameMode] || 0;
        const botWeapons = ['NAIL_GUN', 'PIPE_BOMB', 'ACID_SPRAYER', 'SCRAP_RIFLE', 'SCRAP_RIFLE'];
        for (let i = 0; i < bots; i++) {
            const sp = spawns[(i + 1) % spawns.length];
            const bot = new Bot(this, sp.x, sp.y, i + 1);
            this.players.push(bot);
            const ws = new WeaponSystem(this);
            this.weapons.push(ws);
            const key = botWeapons[i % botWeapons.length];
            ws.switchWeapon(key);
            bot.setWeapon(key);
        }

        if (this.gameMode === 'online') {
            this.remotes = new Map();
            this.setupNet();
        }
    }

    setupNet() {
        const roomName = (this.initRoomName) || this.registry.get('roomName') || 'default';

        // Reuse existing NetClient from WaitingRoomScene if available
        const existingNet = this.registry.get('netClient');
        if (existingNet && existingNet.connected) {
            this.net = existingNet;
            this.registry.set('netClient', null); // consume it
        } else {
            this.net = new NetClient(this.registry.get('serverAddr'), roomName);
            this.net.connect();
        }

        // Propagate the host-selected match timing captured by the waiting room,
        // regardless of whether we reused the existing socket or fresh-joined.
        // This makes the in-game countdown reflect the room host's chosen
        // duration (300/600/900) instead of staying at 0 / never displaying.
        if (this.net.gameDuration) this.gameDuration = this.net.gameDuration;
        if (this.net.gameStartTime) this.gameStartTime = this.net.gameStartTime;

        this.netConnected = false;
        this.lastHitByRemote = null;
        this.matchOver = false;
        this.onlineScores = [];
        this.playerNames = {}; // socketId -> name

        // Status banner
        this.netStatus = this.add.text(GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT - 56,
            'CONNECTING...', {
                fontSize: '16px', fontFamily: 'monospace', color: '#ffcc44',
                backgroundColor: '#000000aa',
            }).setOrigin(0.5).setDepth(50);

        // Scoreboard (top-right, below the kill feed)
        this.netScoreboard = this.add.text(GAME_CONFIG.WIDTH - 14, 142, '', {
            fontSize: '13px', fontFamily: 'monospace', color: '#aaddff',
            align: 'right', backgroundColor: '#00000088',
        }).setOrigin(1, 0).setDepth(50);

        this.net.on('error', () => {
            if (this.netStatus) this.netStatus.setText('SERVER UNREACHABLE - check the server is running');
        });

        this.net.on('joined', (data) => {
            this.netConnected = true;
            this.net.playerIndex = data.playerIndex;
            if (data.gameDuration) this.gameDuration = data.gameDuration;
            // Server-synchronised match clock (also drives the rad-storm HUD).
            if (data.gameStartTime) this.gameStartTime = data.gameStartTime;
            else if (data.gameState === 'playing' && !this.gameStartTime) this.gameStartTime = Date.now();
            if (data.name) this.playerNames[this.net.socket.id] = data.name;
            this.netStatus.setText(`ROOM "${roomName}" - YOU ARE ${data.name || 'P' + (data.playerIndex + 1)}`);
            // Send our saved player name to the server
            const myName = this.registry.get('playerName') || 'Player';
            this.playerNames[this.net.socket.id] = myName;
            this.net.sendName(myName);
            this.net.sendState(this.buildLocalState());
            if (data.scores) this.updateScoreboard(data.scores);
            // Hide crates that are already on cooldown so a mid-match joiner
            // does not see phantom pickups the server has consumed.
            if (Array.isArray(data.pickupsTaken)) {
                for (const t of data.pickupsTaken) {
                    const pickup = this.pickups.getChildren().find((p) => p.pickupId === t.id);
                    if (pickup) this.hidePickup(pickup, t.remainingMs);
                }
            }
        });

        this.net.on('world', (peers) => {
            const seen = new Set();
            for (const peer of peers) {
                seen.add(peer.id);
                if (peer.name) this.playerNames[peer.id] = peer.name;
                let rp = this.remotes.get(peer.id);
                if (!rp) {
                    rp = new RemotePlayer(this, peer.id, peer.playerIndex, peer.name);
                    this.remotes.set(peer.id, rp);
                    this.attachRemoteBody(rp);
                }
                rp.applyState(peer);
            }
            for (const [id, rp] of this.remotes) {
                if (!seen.has(id)) {
                    this.detachRemoteBody(rp);
                    rp.destroy();
                    this.remotes.delete(id);
                }
            }
        });

        this.net.on('peer-left', (id) => {
            const rp = this.remotes.get(id);
            if (rp) {
                this.detachRemoteBody(rp);
                rp.destroy();
                this.remotes.delete(id);
            }
            delete this.playerNames[id];
        });

        this.attachRemoteBody = (rp) => {
            if (!rp.sprite || rp.sprite.body) return;
            this.physics.add.existing(rp.sprite);
            const body = rp.sprite.body;
            body.setImmovable(true);
            body.setAllowGravity(false);
            body.setSize(26, 26);
            if (this.players[0] && this.players[0].sprite) {
                this.physics.add.collider(this.players[0].sprite, rp.sprite);
            }
        };

        this.detachRemoteBody = (rp) => {
            if (!rp.sprite || !rp.sprite.body) return;
            this.physics.world.disableBody(rp.sprite.body);
        };

        this.net.on('peer-event', ({ id, evt }) => {
            if (evt.type === 'weapon') {
                const rp = this.remotes.get(id);
                if (rp) rp.setWeapon(evt.weapon);
            } else if (evt.type === 'elim') {
                const snap = (peerId) => {
                    if (peerId === null) return 'environment';
                    if (this.net && this.net.socket && this.net.socket.id === peerId) return 'You';
                    if (this.playerNames[peerId]) return this.playerNames[peerId];
                    const rp = this.remotes.get(peerId);
                    return rp ? rp.displayName : '?';
                };
                const killer = snap(evt.killerId);
                const victim = snap(evt.victimId);
                this.showKillFeedText(`${killer} > ${victim}`);
                if (evt.killerId && this.net && this.net.socket && evt.killerId === this.net.socket.id) {
                    const audio = this.registry.get('sound');
                    if (audio) audio.killConfirm();
                    if (this.crafting) this.crafting.addScrap(CRAFT_CONFIG.SCRAP_PER_KILL);
                }
                if (this.net && this.net.socket && this.net.socket.id === evt.victimId) {
                    this.handleLocalDeath();
                }
            }
        });

        this.net.on('hp', ({ players }) => {
            for (const p of players) {
                if (this.net && this.net.socket && p.id === this.net.socket.id) {
                    this.applyLocalHP(p.hp, p.alive, p.rad);
                } else {
                    const rp = this.remotes.get(p.id);
                    if (rp) {
                        const wasAlive = rp.alive;
                        rp.health = p.hp;
                        rp.alive = p.alive;
                        if (wasAlive && !rp.alive && rp.sprite) {
                            this.spawnDeathBurst(rp.sprite.x, rp.sprite.y);
                        }
                        if (typeof p.rad === 'number') rp.radExposure = p.rad;
                    }
                }
            }
        });

        // Authoritative pickups: the server decides who grabbed what so every
        // client sees the same crate disappear at the same time.
        this.net.on('pickup-taken', (data) => this.handlePickupTaken(data));

        this.net.on('fx', ({ type, x, y, angle, weapon, radius, ...rest }) => {
            if (type === 'shot' && typeof angle === 'number') {
                this.weapons[0].fireRemote(x, y, angle, weapon);
            } else if (type === 'boom' && x !== undefined && y !== undefined) {
                // We already rendered this blast locally (camera-simulated impact,
                // lifetime expiry, or a remote bullet's impact). Ignore the server
                // echo so one bomb produces ONE blast, not two.
                if (!this.isRecentBlast(x, y, radius || 80)) {
                    this.weapons[0].createExplosion(x, y, radius || 80, 0);
                }
            }
        });

        this.events.on('playerRespawned', () => {
            const p = this.players[0];
            if (this.net && this.net.connected) {
                this.net.sendRespawn(p.sprite.x, p.sprite.y);
            }
        });

        this.net.on('scores', ({ scores }) => this.updateScoreboard(scores));

        this.net.on('room-players', (data) => {
            if (data.players) {
                for (const p of data.players) {
                    if (p.name) this.playerNames[p.id] = p.name;
                }
            }
        });

        this.net.on('match-end', ({ winnerId, rankings, scores }) => {
            this.matchOver = true;
            this.showRankingsScreen(winnerId, rankings || scores);
        });

        this.net.on('game-start', ({ gameDuration, killLimit, startTime }) => {
            // Time-based match tracking
            this.gameDuration = gameDuration || 0;
            this.gameStartTime = startTime || Date.now();
        });

        this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
            if (this.net) this.net.disconnect();
        });

        if (!this.net.connected) {
            this.net.join(roomName);
        } else {
            // Already connected (from WaitingRoomScene), just send state
            this.netConnected = true;
            this.net.playerIndex = this.net.playerIndex || 0;
            if (this.net.joinData) {
                const d = this.net.joinData;
                if (d.name) this.playerNames[this.net.socket.id] = d.name;
                if (!this.gameDuration && d.gameDuration) this.gameDuration = d.gameDuration;
                this.netStatus.setText(`ROOM "${roomName}" - YOU ARE ${d.name || 'P' + (this.net.playerIndex + 1)}`);
            }
            if (this.net.playerIndex !== undefined) {
                this.netStatus.setText(`ROOM "${roomName}" - YOU ARE ${this.playerNames[this.net.socket.id] || 'P' + (this.net.playerIndex + 1)}`);
            }
            this.net.sendState(this.buildLocalState());
        }
    }

    getPlayerName(socketId) {
        if (this.net && this.net.socket && socketId === this.net.socket.id) return 'You';
        if (this.playerNames[socketId]) return this.playerNames[socketId];
        // Fallback for remotes
        const rp = this.remotes && this.remotes.get(socketId);
        if (rp) return rp.displayName;
        return '?';
    }

    updateScoreboard(scores) {
        this.onlineScores = scores || [];
        // Update the detailed scoreboard (top-right)
        if (this.netScoreboard) {
            if (!this.onlineScores.length) { this.netScoreboard.setText(''); }
            else {
                const lines = [];
                const me = this.net ? this.net.playerIndex : 0;
                const sorted = this.onlineScores.slice().sort((a, b) => {
                    if (a.playerIndex === me) return -1;
                    if (b.playerIndex === me) return 1;
                    return b.kills - a.kills;
                });
                for (const s of sorted) {
                    const tag = s.playerIndex === me ? 'YOU' : (s.name || `P${s.playerIndex + 1}`);
                    lines.push(`${tag}: ${s.kills}`);
                }
                this.netScoreboard.setText('SCORE\n' + lines.join('\n'));
            }
        }
        // Refresh the compact top-bar scoreboard with the latest room scores.
        this.refreshScoreboard();
    }

    showRankingsScreen(winnerId, rankings) {
        const overlay = this.add.rectangle(GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT / 2,
            GAME_CONFIG.WIDTH, GAME_CONFIG.HEIGHT, 0x000000, 0.82)
            .setScrollFactor(0).setDepth(200);

        const iWon = winnerId && this.net && this.net.socket && winnerId === this.net.socket.id;
        const audio = this.registry.get('sound');
        if (audio) {
            if (iWon) audio.win(); else audio.lose();
        }

        const titleText = this.add.text(GAME_CONFIG.WIDTH / 2, 90,
            iWon ? 'YOU WIN!' : (winnerId ? 'YOU LOSE' : 'MATCH OVER'), {
                fontSize: iWon ? '52px' : '46px', fontFamily: 'monospace',
                color: iWon ? '#44ff44' : (winnerId ? '#ff4444' : '#ffcc44'),
                fontStyle: 'bold', backgroundColor: '#00000088',
            }).setOrigin(0.5).setScrollFactor(0).setDepth(201);

        // Build the ranked list. If the server payload is empty, fall back to
        // the scoreboard we already have so the screen NEVER shows only the
        // "tap to return" hint.
        let list = (rankings && rankings.length) ? rankings.slice() : [];
        if (!list.length && this.onlineScores && this.onlineScores.length) {
            list = this.onlineScores.slice()
                .sort((a, b) => b.kills - a.kills)
                .map((s, i) => ({
                    rank: i + 1,
                    id: s.id,
                    name: s.name || `P${(s.playerIndex || 0) + 1}`,
                    playerIndex: s.playerIndex,
                    kills: s.kills,
                    isWinner: i === 0,
                }));
        }

        // Rankings list with numbering, winner/loser marking.
        let y = 160;
        if (list.length) {
            const rankColors = ['#ffd700', '#c0c0c0', '#cd7f32', '#e0d0c0', '#e0d0c0', '#e0d0c0'];
            for (const r of list) {
                const color = rankColors[(r.rank - 1)] || '#e0d0c0';
                const rankPrefix = r.rank === 1 ? '\u2605 ' : '';
                const nameStr = r.name || `P${(r.playerIndex || 0) + 1}`;
                const isMe = this.net && this.net.socket && r.id === this.net.socket.id;
                const meTag = isMe ? ' (YOU)' : '';
                const line = this.add.text(GAME_CONFIG.WIDTH / 2, y,
                    `#${r.rank}  ${rankPrefix}${nameStr}${meTag}  -  ${r.kills} kills`, {
                        fontSize: r.rank === 1 ? '24px' : '18px',
                        fontFamily: 'monospace',
                        color: r.rank === 1 ? '#ffd700' : color,
                        fontStyle: r.rank === 1 ? 'bold' : 'normal',
                        backgroundColor: '#00000000',
                    }).setOrigin(0.5).setScrollFactor(0).setDepth(201);
                y += 36;
            }
        } else {
            this.add.text(GAME_CONFIG.WIDTH / 2, y, 'NO SCORES YET - MATCH ENDED', {
                fontSize: '18px', fontFamily: 'monospace', color: '#cccccc',
            }).setOrigin(0.5).setScrollFactor(0).setDepth(201);
        }

        // Buttons: Play Again + Main Menu.
        this.createEndButton(GAME_CONFIG.WIDTH / 2 - 170, GAME_CONFIG.HEIGHT - 70, 'PLAY AGAIN', () => this.playAgain());
        this.createEndButton(GAME_CONFIG.WIDTH / 2 + 170, GAME_CONFIG.HEIGHT - 70, 'MAIN MENU', () => this.scene.start('MenuScene'));

        this.time.delayedCall(400, () => {
            if (this.cursors && this.cursors.esc) {
                this.cursors.esc.once('down', () => this.scene.start('MenuScene'));
            }
        });
    }

    createEndButton(x, y, text, callback) {
        const bg = this.add.rectangle(x, y, 300, 46, 0x3d2b1f, 1)
            .setStrokeStyle(2, 0xccaa44)
            .setScrollFactor(0)
            .setInteractive({ useHandCursor: true })
            .setDepth(202);
        const label = this.add.text(x, y, text, {
            fontSize: '20px', fontFamily: 'monospace', color: '#e0d0c0',
            padding: { x: 10, y: 6 },
        }).setOrigin(0.5).setScrollFactor(0).setDepth(203);
        bg.on('pointerover', () => { bg.setFillStyle(0x5c4033, 1); label.setColor('#ffffff'); });
        bg.on('pointerout', () => { bg.setFillStyle(0x3d2b1f, 1); label.setColor('#e0d0c0'); });
        bg.on('pointerup', () => {
            const a = this.registry.get('sound');
            if (a) a.click();
            callback();
        });
        return { bg, label };
    }

    playAgain() {
        // Online: the old room is finished, go to the lobby to join/start a
        // fresh match. Local modes: instantly restart the same mode.
        if (this.gameMode === 'online') {
            if (this.net) this.net.disconnect();
            this.registry.set('netClient', null);
            this.scene.start('LobbyScene');
        } else {
            this.scene.start('GameScene', { mode: this.gameMode, gameDuration: this.gameDuration || this.initGameDuration });
        }
    }

    // Local mode (practice/ffa): time is up, freeze the match and show the
    // ranking screen built from the local scoreboard, mirroring online end-of-match.
    endLocalMatch() {
        if (this.matchOver) return;
        this.matchOver = true;
        const myName = this.registry.get('playerName') || 'YOU';
        const list = this.players
            .map((p, i) => ({
                rank: 0,
                id: `local-${i}`,
                name: p.isBot ? `Raider ${p.playerId}` : myName,
                playerIndex: i,
                kills: this.scores[i] || 0,
                isWinner: false,
            }))
            .sort((a, b) => b.kills - a.kills)
            .map((r, i) => ({ ...r, rank: i + 1, isWinner: i === 0 }));
        this.showRankingsScreen(null, list);
    }

    showWinScreen(winnerId) {
        this.showRankingsScreen(winnerId, this.onlineScores.map((s, i) => ({
            rank: i + 1,
            id: s.id,
            name: s.name || `P${s.playerIndex + 1}`,
            playerIndex: s.playerIndex,
            kills: s.kills,
            isWinner: s.id === winnerId,
        })));
    }

    buildLocalState() {
        const p = this.players[0];
        return {
            x: p.sprite.x,
            y: p.sprite.y,
            facingRight: p.facingRight,
            angle: this.lastAimAngle || (p.facingRight ? 0 : Math.PI),
            health: p.health,
            alive: !!p.isAlive,
            rad: p.radExposure,
            weapon: this.weapons[0].currentWeapon,
        };
    }

    applyLocalHP(hp, alive, rad) {
        const p = this.players[0];
        p.health = hp;
        if (typeof rad === 'number') p.radExposure = rad;
        if (p.isAlive && !alive) {
            this.handleLocalDeath();
        }
    }

    handleLocalDeath() {
        const p = this.players[0];
        if (!p.isAlive) return;
        p.die('combat');
    }

    createBackground() {
        const w = this.mapData.width * 32;
        const h = this.mapData.height * 32;
        const GROUND_TOP = 28 * 32;

        const sky = this.add.graphics().setScrollFactor(0).setDepth(-1);
        const skyColors = [0x3a1a12, 0x5a2412, 0x7a3214, 0x94401a, 0xb04a18, 0xca5420];
        const bandH = GAME_CONFIG.HEIGHT / skyColors.length;
        for (let i = 0; i < skyColors.length; i++) {
            sky.fillStyle(skyColors[i], 1);
            sky.fillRect(0, i * bandH, GAME_CONFIG.WIDTH, bandH + 1);
        }
        sky.fillStyle(0x241208, 0.55);
        sky.fillRect(0, GROUND_TOP - 60, GAME_CONFIG.WIDTH, 200);

        const sunX = GAME_CONFIG.WIDTH - 220;
        const sunY = 120;

        // Horizonglow bleeding out from the sun and the horizon line for a
        // warmer, more atmospheric wasteland sky.
        const glow = this.add.graphics().setScrollFactor(0).setDepth(-1);
        glow.fillStyle(0xff8844, 0.05);
        glow.fillCircle(sunX, sunY, 190);
        glow.fillStyle(0xffaa55, 0.10);
        glow.fillCircle(sunX, sunY, 150);
        glow.fillStyle(0xff6622, 0.08);
        glow.fillRect(0, GROUND_TOP - 120, GAME_CONFIG.WIDTH, 160);

        const sun = this.add.image(sunX, sunY, this.genSunTexture()).setScrollFactor(0).setDepth(-1);
        sun.setScale(1);

        this.groundWorldY = GROUND_TOP;
        this.genForegroundTexture();
        // Skyline buildings are a subtle background scrim, not solid black walls
        // that obscure gameplay platforms - keep them short, low, and translucent.
        this.farLayer = this.add.tileSprite(GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT, GAME_CONFIG.WIDTH, 240, this.genSkylineTexture('far'))
            .setOrigin(0.5, 1).setScrollFactor(0).setDepth(0).setAlpha(0.30);
        this.midLayer = this.add.tileSprite(GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT, GAME_CONFIG.WIDTH, 190, this.genSkylineTexture('mid'))
            .setOrigin(0.5, 1).setScrollFactor(0).setDepth(0).setAlpha(0.20);
        this.nearLayer = this.add.tileSprite(GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT, GAME_CONFIG.WIDTH, 130, this.genSkylineTexture('near'))
            .setOrigin(0.5, 1).setScrollFactor(0).setDepth(0).setAlpha(0.22);

        // Foreground grass / wire silhouettes scrolling FASTER than the camera
        // for a strong depth read. Kept thin and translucent so it frames the
        // action without hiding feet or bullets.
        this.foreLayer = this.add.tileSprite(GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT, GAME_CONFIG.WIDTH, 64, 'bg_foreground')
            .setOrigin(0.5, 1).setScrollFactor(0).setDepth(8).setAlpha(0.35);

        this.clouds = [];
        for (let i = 0; i < 8; i++) {
            const c = this.add.image(
                Math.random() * GAME_CONFIG.WIDTH,
                40 + Math.random() * 180,
                this.genCloudTexture()
            ).setScrollFactor(0).setDepth(-1).setAlpha(0.25 + Math.random() * 0.15);
            c.setScale(0.6 + Math.random() * 0.9);
            this.clouds.push({ img: c, speed: 6 + Math.random() * 12 });
        }

        const bg = this.add.graphics();
        bg.setDepth(0);
        bg.fillStyle(0x180800, 1);
        bg.fillRect(0, GROUND_TOP, w, h - GROUND_TOP);

        for (let i = 0; i < 40; i++) {
            const rx = Math.random() * w;
            bg.fillStyle([0x2a1608, 0x1f0f06, 0x33200e][Math.floor(Math.random() * 3)], 0.5);
            bg.fillRect(rx, GROUND_TOP + Math.random() * 30, 30 + Math.random() * 90, 4 + Math.random() * 8);
        }

        // Ambient wind-blown ash / ember particles drifting across the sky for
        // a more alive, post-apocalyptic atmosphere.
        this.ash = [];
        for (let i = 0; i < 26; i++) {
            const a = this.add.circle(
                Math.random() * GAME_CONFIG.WIDTH,
                Math.random() * GAME_CONFIG.HEIGHT,
                1 + Math.random() * 1.5,
                0xffb060
            ).setScrollFactor(0).setDepth(1).setAlpha(0.25 + Math.random() * 0.45);
            this.ash.push({ img: a, speed: 20 + Math.random() * 50, drift: (Math.random() - 0.5) * 30, phase: Math.random() * Math.PI * 2 });
        }
    }

    genSunTexture() {
        const key = 'bg_sun';
        if (this.textures.exists(key)) return key;
        const s = 256;
        const g = this.add.graphics();
        g.fillStyle(0xffcc66, 0.10); g.fillCircle(s / 2, s / 2, 120);
        g.fillStyle(0xffcc66, 0.16); g.fillCircle(s / 2, s / 2, 92);
        g.fillStyle(0xffdd88, 1);    g.fillCircle(s / 2, s / 2, 52);
        g.fillStyle(0xfff2c0, 1);    g.fillCircle(s / 2, s / 2, 34);
        g.generateTexture(key, s, s);
        g.destroy();
        return key;
    }

    genSkylineTexture(kind) {
        const key = 'skyline_' + kind;
        if (this.textures.exists(key)) return key;
        const w = 512;
        // The texture must match the tileSprite height exactly; a taller
        // texture shows only its empty top strip and the ruins disappear.
        const hT = kind === 'far' ? 240 : (kind === 'mid' ? 190 : 130);
        const g = this.add.graphics();
        g.fillStyle(0x1a0d08, 0.55);
        if (kind === 'far') {
            for (let i = 0; i < 18; i++) {
                const bw = 24 + Math.random() * 42;
                const bh = 40 + Math.random() * 150;
                g.fillRect(i * (w / 18) - 10, hT - bh, bw, bh);
            }
            for (let i = 0; i < 5; i++) {
                const bx = Math.random() * w;
                const bh = 80 + Math.random() * 120;
                g.fillRect(bx, hT - bh, 16, bh);
                g.fillRect(bx + 10, hT - bh - 40, 14, 40);
            }
        } else if (kind === 'mid') {
            // Closer, more broken ruins: uneven rooftops, snapped antennae,
            // and a few leaning slabs.
            for (let i = 0; i < 10; i++) {
                const bw = 40 + Math.random() * 70;
                const bh = 50 + Math.random() * 100;
                const bx = i * (w / 10) - 12;
                g.fillRect(bx, hT - bh, bw, bh);
                g.fillRect(bx + bw * 0.6, hT - bh - 18 - Math.random() * 16, bw * 0.3, 26);
                if (Math.random() > 0.45) {
                    const ax = bx + 6 + Math.random() * (bw - 12);
                    g.fillRect(ax, hT - bh - 26, 3, 26);
                }
            }
            g.lineStyle(2, 0x1a0d08, 0.5);
            g.lineBetween(0, hT - 18, w, hT - 30);
        } else {
            for (let i = 0; i < 12; i++) {
                const bw = 30 + Math.random() * 60;
                const bh = 40 + Math.random() * 80;
                g.fillRect(i * (w / 12) - 10, hT - bh, bw, bh);
                if (Math.random() > 0.5) g.fillRect(i * (w / 12) + 8, hT - bh - 18, 8, 18);
            }
        }
        g.generateTexture(key, w, hT);
        g.destroy();
        this.textures.get(key).setFilter(Phaser.Textures.FilterMode.NEAREST);
        return key;
    }

    // Bottom-edge foreground silhouettes (blades + barbed wire) that slide past
    // faster than the playfield to sell depth.
    genForegroundTexture() {
        const key = 'bg_foreground';
        if (this.textures.exists(key)) return key;
        const w = 256;
        const h = 64;
        const g = this.add.graphics();
        g.fillStyle(0x120800, 0.85);
        for (let x = 0; x < w; x += 7) {
            const bh = 14 + Math.random() * 20;
            g.fillTriangle(x, h, x + 3, h - bh, x + 6, h);
            if (x % 21 === 0) {
                const bh2 = 10 + Math.random() * 12;
                g.fillRect(x + 2, h - bh2, 3, bh2);
            }
        }
        // Wire posts + sagging line
        g.fillStyle(0x120800, 0.9);
        g.fillRect(18, h - 40, 4, 40);
        g.fillRect(122, h - 34, 4, 34);
        g.fillRect(226, h - 44, 4, 44);
        g.lineStyle(2, 0x120800, 0.8);
        g.lineBetween(20, h - 38, 124, h - 32);
        g.lineBetween(124, h - 32, 228, h - 42);
        g.generateTexture(key, w, h);
        g.destroy();
        this.textures.get(key).setFilter(Phaser.Textures.FilterMode.NEAREST);
        return key;
    }

    genCloudTexture() {
        const key = 'bg_cloud';
        if (this.textures.exists(key)) return key;
        const g = this.add.graphics();
        g.fillStyle(0xffe8d0, 1);
        g.fillEllipse(48, 40, 50, 26);
        g.fillEllipse(72, 34, 44, 30);
        g.fillEllipse(96, 42, 40, 22);
        g.generateTexture(key, 160, 64);
        g.destroy();
        return key;
    }

    updateParallax(delta = 16) {
        const cam = this.cameras.main;
        const dt = Math.min(delta, 50) / 1000;
        const groundScreenY = this.groundWorldY - cam.scrollY;
        if (this.farLayer) {
            this.farLayer.y = groundScreenY;
            this.farLayer.tilePositionX = cam.scrollX * 0.2;
        }
        if (this.midLayer) {
            this.midLayer.y = groundScreenY + 4;
            this.midLayer.tilePositionX = cam.scrollX * 0.32;
        }
        if (this.nearLayer) {
            this.nearLayer.y = groundScreenY + 2;
            this.nearLayer.tilePositionX = cam.scrollX * 0.45;
        }
        if (this.foreLayer) {
            this.foreLayer.y = groundScreenY + 10;
            this.foreLayer.tilePositionX = cam.scrollX * 1.25;
        }
        if (this.clouds) {
            for (const c of this.clouds) {
                c.img.x += c.speed * dt;
                if (c.img.x > GAME_CONFIG.WIDTH + 80) c.img.x = -80;
            }
        }
        if (this.ash) {
            for (const a of this.ash) {
                a.img.x += a.speed * dt;
                a.img.y += a.drift * dt + Math.sin(a.phase) * 0.04;
                a.phase += dt * 3;
                if (a.img.x > GAME_CONFIG.WIDTH + 10) a.img.x = -10;
                if (a.img.y < -10) a.img.y = GAME_CONFIG.HEIGHT + 10;
                if (a.img.y > GAME_CONFIG.HEIGHT + 10) a.img.y = -10;
            }
        }
        this.updateStormVisuals(dt);
    }

    createEffects() {
        // Screen-edge vignette pulls focus to the fight; the red copy is
        // flashed whenever the local player takes a hit.
        this.add.image(GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT / 2, 'vignette')
            .setScrollFactor(0).setDepth(180)
            .setDisplaySize(GAME_CONFIG.WIDTH, GAME_CONFIG.HEIGHT).setAlpha(0.9);
        this.damageFlash = this.add.image(GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT / 2, 'damage_vignette')
            .setScrollFactor(0).setDepth(181)
            .setDisplaySize(GAME_CONFIG.WIDTH, GAME_CONFIG.HEIGHT).setAlpha(0);

        // Bullet tracers are drawn into one additive Graphics each frame
        // instead of spawning a game object per projectile.
        this.bulletTrail = this.add.graphics().setDepth(9);
        this.bulletTrail.setBlendMode(Phaser.BlendModes.ADD);

        this.sparkEmitter = this.add.particles(0, 0, 'spark', {
            lifespan: { min: 160, max: 420 },
            speed: { min: 60, max: 240 },
            angle: { min: 0, max: 360 },
            gravityY: 700,
            scale: { start: 1.1, end: 0 },
            alpha: { start: 1, end: 0 },
            blendMode: 'ADD',
            emitting: false,
        });
        this.sparkEmitter.setDepth(14);

        this.smokeEmitter = this.add.particles(0, 0, 'smoke_puff', {
            lifespan: { min: 420, max: 900 },
            speed: { min: 12, max: 60 },
            angle: { min: 0, max: 360 },
            gravityY: -20,
            scale: { start: 0.3, end: 1.3 },
            alpha: { start: 0.28, end: 0 },
            tint: 0x9a8a72,
            emitting: false,
        });
        this.smokeEmitter.setDepth(13);
    }

    sparkBurst(x, y, color, count = 6) {
        if (!this.sparkEmitter) return;
        if (this.sparkEmitter.setParticleTint) this.sparkEmitter.setParticleTint(color);
        this.sparkEmitter.explode(count, x, y);
    }

    smokePuff(x, y, count = 3, spread = 6) {
        if (!this.smokeEmitter) return;
        for (let i = 0; i < count; i++) {
            this.smokeEmitter.explode(1,
                x + (Math.random() - 0.5) * spread * 2,
                y + (Math.random() - 0.5) * spread * 2);
        }
    }

    spawnMuzzleFlash(x, y, angle, cfg) {
        if (!cfg) return;
        const color = cfg.color || 0xffcc66;
        const flash = this.add.image(x, y, 'muzzle_flash')
            .setDepth(12)
            .setBlendMode(Phaser.BlendModes.ADD)
            .setTint(color)
            .setRotation(angle)
            .setScale(cfg.explosive ? 2.2 : 1.8);
        this.tweens.add({
            targets: flash,
            alpha: 0,
            scale: flash.scale * 1.6,
            duration: 80,
            onComplete: () => flash.destroy(),
        });
        this.sparkBurst(
            x + Math.cos(angle) * 6,
            y + Math.sin(angle) * 6,
            color,
            cfg.explosive ? 5 : 2
        );
    }

    spawnImpact(x, y, color, onSurface) {
        this.sparkBurst(x, y, color || 0xffcc66, onSurface ? 5 : 4);
        if (onSurface) this.smokePuff(x, y, 2, 5);
    }

    flashDamage() {
        if (!this.damageFlash) return;
        // Rapid-fire weapons (acid, nails) can land several hits in a few
        // frames; throttle so the vignette pulses instead of strobing.
        if (this.time.now - (this._lastDmgFlash || 0) < 120) return;
        this._lastDmgFlash = this.time.now;
        this.tweens.killTweensOf(this.damageFlash);
        this.damageFlash.setAlpha(0.75);
        this.tweens.add({
            targets: this.damageFlash,
            alpha: 0,
            duration: 260,
            ease: 'Quad.easeOut',
        });
        this.cameras.main.shake(90, 0.003);
    }

    spawnDeathBurst(x, y) {
        this.sparkBurst(x, y - 8, 0xff6644, 16);
        this.sparkBurst(x, y - 8, 0xffaa66, 8);
        this.smokePuff(x, y - 8, 4, 12);
        const cam = this.cameras.main;
        const dist = Phaser.Math.Distance.Between(x, y, cam.midPoint.x, cam.midPoint.y);
        if (dist < 700) cam.shake(140, 0.003 + 0.004 * (1 - dist / 700));
    }

    drawBulletTrails() {
        const g = this.bulletTrail;
        if (!g) return;
        g.clear();
        const trace = (group) => {
            if (!group) return;
            group.children.each((b) => {
                if (!b.active || !b.body || !b.body.velocity) return;
                const vx = b.body.velocity.x;
                const vy = b.body.velocity.y;
                if (vx === 0 && vy === 0) return;
                const cfg = WEAPON_CONFIG[b.weaponKey] || WEAPON_CONFIG.SCRAP_RIFLE;
                const color = cfg.color || 0xffaa00;
                g.lineStyle(cfg.explosive ? 5 : 3, color, cfg.explosive ? 0.6 : 0.5);
                g.lineBetween(b.x - vx * 0.028, b.y - vy * 0.028, b.x, b.y);
                g.fillStyle(color, 0.55);
                g.fillCircle(b.x, b.y, cfg.explosive ? 3.5 : 2);
            });
        };
        for (const ws of this.weapons) {
            trace(ws.projectiles);
            if (this.gameMode === 'online') trace(ws.remoteProjectiles);
        }
    }

    createUI() {
        const ui = this.add.container(0, 0).setScrollFactor(0).setDepth(200);
        this.ui = ui;

        this.topBar = this.add.rectangle(GAME_CONFIG.WIDTH / 2, 0, GAME_CONFIG.WIDTH, 44, 0x000000, 0.55)
            .setOrigin(0.5, 0);
        ui.add(this.topBar);

        // Sound toggle (top-right, next to the settings gear of the touch
        // controls). The rectangle is pushed into the shared `ui` container, and
        // because Phaser object-level hit-testing does not reliably fire for
        // container children here, we drive the toggle from a scene-level
        // pointerup handler with a manual bounds hit test (proven pattern used
        // by TouchControls).
        const soundOn = this.registry.get('soundEnabled') !== false;
        const soundBtnBg = this.add.rectangle(GAME_CONFIG.WIDTH - 170, 28, 96, 30, 0x2a1a10, 0.85)
            .setOrigin(0, 0.5)
            .setStrokeStyle(1, 0xccaa44);
        this.soundBtnLabel = this.add.text(GAME_CONFIG.WIDTH - 122, 28, soundOn ? 'SOUND: ON' : 'SOUND: OFF', {
            fontSize: '13px', fontFamily: 'monospace', color: soundOn ? '#aaffaa' : '#ff6666', fontStyle: 'bold'
        }).setOrigin(0.5);
        this.soundBtnBg = soundBtnBg;
        this.soundBtnRect = { x: soundBtnBg.x, y: soundBtnBg.y - 15, w: 96, h: 30 };
        ui.add([soundBtnBg, this.soundBtnLabel]);
        this.input.on('pointerup', (pointer) => {
            if (this.pauseUI) return;
            if (this.crafting && this.crafting.isOpen) return;
            const s = this.soundBtnRect;
            const px = pointer.x, py = pointer.y;
            if (s && this.matchOver !== true &&
                px >= s.x && px <= s.x + s.w && py >= s.y && py <= s.y + s.h) {
                const wasOn = (this.registry.get('sound') || {}).enabled !== false;
                this.setSoundEnabled(!wasOn);
                if (this.killFeed) this.showKillFeedText(wasOn ? 'SOUND OFF' : 'SOUND ON');
            }
        });

        // Health (top-left)
        this.healthBarBg = this.add.rectangle(210, 22, 180, 18, 0x222222, 1).setOrigin(0, 0.5);
        this.healthBarFill = this.add.rectangle(211, 22, 178, 16, 0x44cc44, 1).setOrigin(0, 0.5);
        this.healthText = this.add.text(318, 14, '100', {
            fontSize: '15px', fontFamily: 'monospace', color: '#ffffff', fontStyle: 'bold'
        });
        ui.add([this.healthBarBg, this.healthBarFill, this.healthText]);

        // Radiation exposure meter (thin bar under health; hidden until exposed)
        this.radBarBg = this.add.rectangle(210, 40, 180, 8, 0x1f2a1f, 1).setOrigin(0, 0.5);
        this.radBarFill = this.add.rectangle(211, 40, 178, 6, 0x44ff44, 1).setOrigin(0, 0.5);
        this.radText = this.add.text(396, 33, 'RAD', {
            fontSize: '10px', fontFamily: 'monospace', color: '#7fdd7f', fontStyle: 'bold'
        });
        this.radBarBg.setVisible(false);
        this.radBarFill.setVisible(false);
        this.radText.setVisible(false);
        ui.add([this.radBarBg, this.radBarFill, this.radText]);

        // Rad-storm warning: green screen wash + banner while a storm is active.
        this.stormOverlay = this.add.rectangle(GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT / 2,
            GAME_CONFIG.WIDTH, GAME_CONFIG.HEIGHT, 0x44ff00, 0.06)
            .setScrollFactor(0).setDepth(190).setVisible(false);
        this.stormBanner = this.add.text(GAME_CONFIG.WIDTH / 2, 62, 'RAD STORM - EXPOSURE RISING', {
            fontSize: '14px', fontFamily: 'monospace', color: '#66ff66', fontStyle: 'bold',
            backgroundColor: '#00000088',
        }).setOrigin(0.5).setDepth(200).setVisible(false);

        // Scoreboard (BGMI-TDM style): a compact horizontal list INSIDE the top
        // bar showing EVERY player's name + kills. Works for practice/ffa (local
        // player + bots) and online (all room members). Rebuilt by
        // refreshScoreboard().
        this.boardContainer = this.add.container(GAME_CONFIG.WIDTH / 2, 22);
        ui.add(this.boardContainer);
        this.refreshScoreboard();

        // Timer display (top-left, left of the health bar)
        this.timerText = this.add.text(14, 6, '', {
            fontSize: '14px', fontFamily: 'monospace', color: '#ffcc44',
            backgroundColor: '#00000088',
        }).setOrigin(0, 0);
        ui.add(this.timerText);

        // --- WEAPON SLOTS ---
        this.weaponSlots = [];
        const slotW = 64;
        const slotH = 56;
        const slotGap = 10;
        const startX = GAME_CONFIG.WIDTH / 2 - (slotW * Object.keys(WEAPON_CONFIG).length + slotGap * (Object.keys(WEAPON_CONFIG).length - 1)) / 2;
        const slotY = GAME_CONFIG.HEIGHT - slotH - 14;

        let idx = 0;
        for (const [key, cfg] of Object.entries(WEAPON_CONFIG)) {
            const slot = this.add.container(0, 0);
            const bg = this.add.rectangle(startX + idx * (slotW + slotGap) + slotW / 2, slotY + slotH / 2, slotW, slotH, idx === 0 ? 0xccaa44 : 0x2a1a10, idx === 0 ? 0.8 : 0.6)
                .setStrokeStyle(2, idx === 0 ? 0xffdd66 : 0x8a6a4a);
            const icon = this.add.image(startX + idx * (slotW + slotGap) + slotW / 2, slotY + 10, cfg.sprite);
            icon.setScale(0.8);
            const keyLabel = this.add.text(startX + idx * (slotW + slotGap) + slotW / 2, slotY + slotH - 22, (idx + 1).toString(), {
                fontSize: '12px', fontFamily: 'monospace', color: '#ccaa44'
            }).setOrigin(0.5, 0);
            const ammoLabel = this.add.text(startX + idx * (slotW + slotGap) + slotW / 2, slotY + slotH - 8, cfg.ammo.toString(), {
                fontSize: '12px', fontFamily: 'monospace', color: '#e0d0c0'
            }).setOrigin(0.5, 0.5);
            slot.add([bg, icon, keyLabel, ammoLabel]);
            slot.module = { bg, icon, keyLabel, ammoLabel, key };
            ui.add(slot);
            this.weaponSlots.push(slot);

            const rect = this.add.rectangle(startX + idx * (slotW + slotGap) + slotW / 2, slotY + slotH / 2, slotW, slotH, 0xffffff, 0)
                .setInteractive({ useHandCursor: true });
            rect.on('pointerdown', () => this.selectWeapon(key));
            ui.add(rect);

            idx++;
        }

        this.input.on('pointerdown', (pointer) => {
            if (!this.weaponSlots || !this.weaponSlots.length) return;
            if (this.pauseUI) return;
            if (this.touchControls && this.touchControls.settingsMode) return;
            const px = pointer.x, py = pointer.y;
            for (let s = 0; s < this.weaponSlots.length; s++) {
                const b = this.weaponSlots[s].module.bg;
                if (Math.abs(px - b.x) < slotW / 2 + 4 && Math.abs(py - b.y) < slotH / 2 + 4) {
                    this.selectWeapon(this.weaponSlots[s].module.key);
                    return;
                }
            }
        });

        // Ammo big display
        this.bigAmmo = this.add.text(startX - 30, slotY + slotH / 2, '30', {
            fontSize: '28px', fontFamily: 'monospace', color: '#ffffff', fontStyle: 'bold'
        }).setOrigin(1, 0.5);
        ui.add(this.bigAmmo);

        // --- KILL FEED ---
        this.killFeed = this.add.text(GAME_CONFIG.WIDTH - 14, 56, '', {
            fontSize: '13px', fontFamily: 'monospace', color: '#ffcc66', align: 'right', backgroundColor: '#00000088'
        }).setOrigin(1, 0);
        ui.add(this.killFeed);

        // Grapple cooldown
        this.grappleCd = this.add.text(14, GAME_CONFIG.HEIGHT - 40, 'GRAPPLE READY', {
            fontSize: '12px', fontFamily: 'monospace', color: '#ccaa44'
        });
        ui.add(this.grappleCd);

        // Controls hint
        this.controlsHint = this.add.text(14, GAME_CONFIG.HEIGHT - 18,
            'CLICK: Shoot | R: Reload | R-CLICK: Grapple | WASD: Move | SPACE: Jump | 1-4: Weapons | Q: Cling | B: Bench', {
            fontSize: '11px', fontFamily: 'monospace', color: '#665544'
        });
        ui.add(this.controlsHint);
    }

    selectWeapon(key) {
        if (this.crafting && this.crafting.isOpen) return;
        if (WEAPON_CONFIG[key]) {
            this.weapons[0].switchWeapon(key);
            this.players[0].setWeapon(key);
            if (this.gameMode === 'online' && this.net) {
                this.net.sendEvent({ type: 'weapon', weapon: key });
            }
        }
    }

    collectPickup(player, pickup) {
        if (!player.isAlive || !pickup.active) return;
        const isLocal = player === this.players[0];
        if (this.gameMode === 'online') {
            // Ask the server; the 'pickup-taken' broadcast hides it for everyone.
            if (isLocal && this.net && pickup.pickupId) {
                this.net.sendPickupTake(pickup.pickupId);
            }
            return;
        }
        const audio = this.registry.get('sound');
        if (audio) audio.pickup();
        if (pickup.pickupType === 'health') {
            player.health = Math.min(player.health + 30, PLAYER_CONFIG.MAX_HEALTH);
        } else if (pickup.pickupType === 'weapon' && pickup.weapon) {
            this.applyWeaponTo(player, pickup.weapon);
        }
        this.hidePickup(pickup);
    }

    hidePickup(pickup, respawnMs) {
        // Weapons take a little longer to respawn; add randomness so spawned
        // items don't all come back together.
        const base = pickup.pickupType === 'weapon' ? 18000 : 12000;
        const respawn = respawnMs || base + Math.floor(Math.random() * 5000);
        pickup.body.enable = false;
        pickup.setAlpha(0);
        this.time.delayedCall(respawn, () => {
            if (pickup && pickup.scene) {
                pickup.body.enable = true;
                pickup.setAlpha(1);
            }
        });
    }

    handlePickupTaken(data) {
        if (!data || !data.id) return;
        const pickup = this.pickups.getChildren().find((p) => p.pickupId === data.id);
        if (!pickup) return;
        const audio = this.registry.get('sound');
        if (audio) audio.pickup();
        this.hidePickup(pickup, data.respawnMs);
        if (data.by && this.net && this.net.socket && data.by === this.net.socket.id && data.weapon) {
            this.applyWeaponTo(this.players[0], data.weapon);
        }
    }

    // Give a weapon + full magazine to whichever player picked it up.
    applyWeaponTo(player, key) {
        if (!WEAPON_CONFIG[key]) return;
        const idx = this.players.indexOf(player);
        if (idx < 0) return;
        this.weapons[idx].switchWeapon(key);
        this.weapons[idx].addAmmo(key, WEAPON_CONFIG[key].ammo);
        player.setWeapon(key);
        if (idx === 0 && this.gameMode === 'online' && this.net) {
            this.net.sendEvent({ type: 'weapon', weapon: key });
        }
    }

    nameOfPlayer(player) {
        if (player === this.players[0]) return this.registry.get('playerName') || 'You';
        return player.isBot ? `Raider ${player.playerId}` : 'Player';
    }

    showKillFeed(player, cause) {
        const victim = this.nameOfPlayer(player);
        if (cause === 'radiation') {
            this.pushKillFeed(`${victim} died from radiation`);
            return;
        }
        const killer = (player.lastHitFrom !== undefined && this.players[player.lastHitFrom])
            ? this.nameOfPlayer(this.players[player.lastHitFrom])
            : null;
        this.pushKillFeed(killer ? `${killer} > ${victim}` : `${victim} eliminated`);
    }

    showKillFeedText(msg) {
        this.pushKillFeed(msg);
    }

    // Stack the last few events instead of letting a single line overwrite
    // itself in a busy firefight.
    pushKillFeed(text) {
        if (!this.killFeed) return;
        const entry = { text, born: this.time.now };
        this.feedEntries.push(entry);
        while (this.feedEntries.length > 3) this.feedEntries.shift();
        this.renderKillFeed();
        this.time.delayedCall(4000, () => {
            const i = this.feedEntries.indexOf(entry);
            if (i >= 0) { this.feedEntries.splice(i, 1); this.renderKillFeed(); }
        });
    }

    renderKillFeed() {
        if (!this.killFeed) return;
        this.killFeed.setText(this.feedEntries.map((e) => e.text).join('\n'));
    }

    showHitMarker(x, y, color = 0xffee88) {
        const g = this.add.graphics().setDepth(30);
        g.lineStyle(2, color, 0.9);
        const s = 5, o = 2;
        g.lineBetween(x - s, y - s, x - o, y - o);
        g.lineBetween(x + o, y + o, x + s, y + s);
        g.lineBetween(x + s, y - s, x + o, y - o);
        g.lineBetween(x - o, y + o, x - s, y + s);
        this.tweens.add({ targets: g, alpha: 0, duration: 180, onComplete: () => g.destroy() });
    }

    // --- PAUSE / QUIT ---
    togglePause() {
        if (this.matchOver) return;
        if (this.pauseUI) this.resumeGame();
        else this.openPauseMenu();
    }

    openPauseMenu() {
        if (this.pauseUI) return;
        this.isPaused = true;
        if (this.gameMode !== 'online') {
            this.physics.pause();
            this.time.paused = true;
        }
        const cx = GAME_CONFIG.WIDTH / 2;
        const cy = GAME_CONFIG.HEIGHT / 2;
        const dim = this.add.rectangle(cx, cy, GAME_CONFIG.WIDTH, GAME_CONFIG.HEIGHT, 0x000000, 0.7)
            .setScrollFactor(0).setDepth(400).setInteractive();
        const title = this.add.text(cx, cy - 110, 'PAUSED', {
            fontSize: '44px', fontFamily: 'monospace', color: '#ffcc44', fontStyle: 'bold',
        }).setOrigin(0.5).setScrollFactor(0).setDepth(401);
        const note = this.add.text(cx, cy - 66,
            this.gameMode === 'online' ? 'OPPONENTS KEEP PLAYING WHILE YOU SIT OUT' : '', {
                fontSize: '13px', fontFamily: 'monospace', color: '#aa9977',
            }).setOrigin(0.5).setScrollFactor(0).setDepth(401);
        const resume = this.createPauseButton(cx, cy, 'RESUME', () => this.resumeGame());
        const quit = this.createPauseButton(cx, cy + 66, 'QUIT TO MENU', () => this.quitToMenu());
        this.pauseUI = [dim, title, note, ...resume, ...quit];
    }

    createPauseButton(x, y, text, cb) {
        const bg = this.add.rectangle(x, y, 300, 46, 0x3d2b1f, 1)
            .setStrokeStyle(2, 0xccaa44)
            .setScrollFactor(0)
            .setDepth(402)
            .setInteractive({ useHandCursor: true });
        const label = this.add.text(x, y, text, {
            fontSize: '20px', fontFamily: 'monospace', color: '#e0d0c0',
        }).setOrigin(0.5).setScrollFactor(0).setDepth(403);
        bg.on('pointerover', () => { bg.setFillStyle(0x5c4033, 1); label.setColor('#ffffff'); });
        bg.on('pointerout', () => { bg.setFillStyle(0x3d2b1f, 1); label.setColor('#e0d0c0'); });
        bg.on('pointerdown', () => {
            const a = this.registry.get('sound');
            if (a) a.click();
            cb();
        });
        return [bg, label];
    }

    resumeGame() {
        if (!this.pauseUI) return;
        for (const o of this.pauseUI) o.destroy();
        this.pauseUI = null;
        this.isPaused = false;
        if (this.gameMode !== 'online') {
            this.physics.resume();
            this.time.paused = false;
        }
    }

    quitToMenu() {
        this.resumeGame();
        if (this.net) this.net.disconnect();
        this.registry.set('netClient', null);
        this.scene.start('MenuScene');
    }

    setSoundEnabled(on) {
        const audio = this.registry.get('sound');
        if (audio) {
            audio.enabled = on;
            audio.setMaster(on);
            // Also flip the per-stream flags the SFX/music guards actually
            // check, so muting reliably silences regardless of gain-node state.
            if (typeof audio.setSfx === 'function') audio.setSfx(on);
            if (typeof audio.setMusic === 'function') audio.setMusic(on);
            this.registry.set('soundEnabled', on);
            try { localStorage.setItem('ws_sound_on', on ? '1' : '0'); } catch (e) {}
        }
        if (this.soundBtnLabel) {
            this.soundBtnLabel.setText(on ? 'SOUND: ON' : 'SOUND: OFF');
            this.soundBtnLabel.setColor(on ? '#aaffaa' : '#ff6666');
        }
    }

// Top-bar scoreboard (BGMI-TDM style) for ALL modes: practice/ffa use the
    // local player + bots, online uses the room's score list. Sorted by kills,
    // the leader is gold and your row is highlighted.
    refreshScoreboard() {
        if (!this.boardContainer) return;
        this.boardContainer.removeAll(true);

        let entries = [];
        if (this.gameMode === 'online') {
            const me = this.net ? this.net.playerIndex : 0;
            entries = (this.onlineScores || []).map((s) => ({
                name: (s.playerIndex === me
                    ? (this.registry.get('playerName') || 'YOU')
                    : (s.name || `P${s.playerIndex + 1}`)).toUpperCase(),
                kills: s.kills,
                isYou: s.playerIndex === me,
            }));
        } else {
            const myName = (this.registry.get('playerName') || 'YOU').toUpperCase();
            entries = this.players.map((p, i) => ({
                name: p.isBot ? `RAIDER ${p.playerId}` : myName,
                kills: this.scores[i] || 0,
                isYou: i === 0,
            }));
        }
        if (!entries.length) return;

        entries.sort((a, b) => (b.kills - a.kills) || (a.isYou ? -1 : 1));
        const leaderKills = entries[0].kills;

        let x = 0;
        for (let e = 0; e < entries.length; e++) {
            const en = entries[e];
            const isLeader = en.kills === leaderKills && leaderKills > 0;
            const seg = this.add.text(0, 0, `${en.name} ${en.kills}`, {
                fontSize: '13px', fontFamily: 'monospace', fontStyle: en.isYou ? 'bold' : 'normal',
                color: en.isYou ? '#ffcc66' : (isLeader ? '#ffd700' : '#d8c8a8'),
            }).setOrigin(0, 0.5);
            seg.x = x;
            x += seg.width + 10;
            this.boardContainer.add(seg);
            if (e < entries.length - 1) {
                const sep = this.add.text(x, 0, '|', {
                    fontSize: '12px', fontFamily: 'monospace', color: '#6a5a4a',
                }).setOrigin(0, 0.5);
                this.boardContainer.add(sep);
                x += sep.width + 10;
            }
        }

        // Center the board in the free stretch between the health cluster and the
// sound button. Container.width stays 0 in Phaser, so measure the laid-out
// children instead.
        const bounds = this.boardContainer.getBounds();
        const bandL = 412;
        const bandR = GAME_CONFIG.WIDTH - 190;
        this.boardContainer.x = Phaser.Math.Clamp(
            bandL + (bandR - bandL - bounds.width) / 2,
            bandL,
            Math.max(bandL, bandR - bounds.width)
        );
        this.boardContainer.y = 22;
    }

    // Track blasts we've already rendered locally so a matching server 'boom'
    // echo doesn't render the same explosion a second time.
    recordLocalBlast(x, y) {
        const now = this.time.now;
        this.localBlasts = this.localBlasts.filter((b) => now - b.t < 800);
        this.localBlasts.push({ x, y, t: now });
    }

    isRecentBlast(x, y, radius) {
        const now = this.time.now;
        this.localBlasts = this.localBlasts.filter((b) => now - b.t < 800);
        const m = Math.max(radius || 80, 90);
        return this.localBlasts.some((b) => {
            const dx = b.x - x;
            const dy = b.y - y;
            return dx * dx + dy * dy < m * m;
        });
    }

    update(time, delta) {
        if (this.isPaused) return;
        this.gameTime += delta;

        this.updateParallax(delta);

        // Match over: freeze simulation so the rankings screen isn't a
        // background brawl that keeps changing the score under the overlay.
        if (this.matchOver) {
            if (this.crafting && this.crafting.isOpen) this.crafting.close();
            return;
        }

        // --- UPDATE PLAYERS ---
        for (let i = 0; i < this.players.length; i++) {
            const player = this.players[i];
            if (player.isBot) {
                player.update(null, null, time);
                if (player.isAlive && player.shouldShoot(time)) {
                    const angle = player.getShootAngle();
                    const recoil = this.weapons[i].fire(player.sprite.x, player.sprite.y - 8, angle, time, player);
                    if (recoil && player.sprite.body) {
                        player.sprite.body.setVelocityX(player.sprite.body.velocity.x + recoil);
                    }
                }
                if (this.weapons[i].mag[this.weapons[i].currentWeapon] === 0 && !this.weapons[i].isReloadingWeapon) {
                    this.weapons[i].reload(time);
                }
            } else {
                const ctl = {
                    left: this.touchControls.state.left,
                    right: this.touchControls.state.right,
                    jump: this.touchControls.state.jumpPressed,
                    jumpHeld: this.touchControls.state.jump,
                };
                player.update(this.cursors, this.input.activePointer, time, ctl);

                if (Phaser.Input.Keyboard.JustDown(this.cursors.weapon1)) this.selectWeapon('SCRAP_RIFLE');
                if (Phaser.Input.Keyboard.JustDown(this.cursors.weapon2)) this.selectWeapon('NAIL_GUN');
                if (Phaser.Input.Keyboard.JustDown(this.cursors.weapon3)) this.selectWeapon('PIPE_BOMB');
                if (Phaser.Input.Keyboard.JustDown(this.cursors.weapon4)) this.selectWeapon('ACID_SPRAYER');

                if (Phaser.Input.Keyboard.JustDown(this.cursors.reload) || this.touchControls.state.reloadPressed) {
                    this.weapons[0].reload(time);
                }

                const stick = this.touchControls.state.fireAngle;
                const mousePointer = this.input.activePointer;
                // Phaser's Pointer exposes `wasTouch`, not `pointerType`. Gating
                // on the pointer (not just the device) keeps mouse aim/shoot
                // working on touch-capable laptops too.
                const isMousePointer = !mousePointer.wasTouch;
                let aimX, aimY;
                if (typeof stick === 'number') {
                    aimX = player.sprite.x + Math.cos(stick) * 200;
                    aimY = (player.sprite.y - 8) + Math.sin(stick) * 200;
                } else if (isMousePointer) {
                    aimX = mousePointer.worldX;
                    aimY = mousePointer.worldY;
                } else {
                    aimX = player.sprite.x + (player.facingRight ? 1 : -1) * 100;
                    aimY = player.sprite.y;
                }

                const mouseShoot = isMousePointer && mousePointer.isDown;
                const touchShoot = this.touchControls.state.shoot;
                const wantsShoot = (mouseShoot || touchShoot);

                this.lastAimAngle = Phaser.Math.Angle.Between(
                    player.sprite.x, player.sprite.y - 8, aimX, aimY
                );

                if (wantsShoot && player.isAlive && !this.weapons[0].isReloadingWeapon &&
                    (!this.crafting || !this.crafting.isOpen)) {
                    const angle = Phaser.Math.Angle.Between(
                        player.sprite.x, player.sprite.y - 8, aimX, aimY
                    );
                    player.facingRight = angle > -Math.PI / 2 && angle < Math.PI / 2;
                    player.sprite.setFlipX(!player.facingRight);
                    const recoil = this.weapons[0].fire(player.sprite.x, player.sprite.y - 8, angle, time, player);
                    if (recoil && player.sprite.body) {
                        player.sprite.body.setVelocityX(player.sprite.body.velocity.x + recoil);
                    }
                    if (recoil && this.gameMode === 'online' && this.net) {
                        this.net.sendFire(
                            player.sprite.x, player.sprite.y - 8, angle,
                            this.weapons[0].currentWeapon
                        );
                    }
                }

                // One tap = one hook. Aim it with the FIRE stick if held, otherwise lob it
                // up-forward in the facing direction (the old fixed up-right point
                // made mobile grapples nearly unusable).
                if (this.touchControls.state.grapplePressed && player.canGrapple && !player.grappleActive) {
                    const stickAngle = this.touchControls.state.fireAngle;
                    const gAngle = (typeof stickAngle === 'number')
                        ? stickAngle
                        : (player.facingRight ? -0.9 : -Math.PI + 0.9);
                    const gRange = 260;
                    player.fireGrapple(
                        player.sprite.x + Math.cos(gAngle) * gRange,
                        player.sprite.y - 8 + Math.sin(gAngle) * gRange
                    );
                }
            }
        }

        this.touchControls.consumePressed();

        // --- BULLET CONTACTS (surface + players) ---
        // All projectiles are resolved manually here (no Arcade colliders) so a
        // bomb's explosion happens EXACTLY where the bomb is, and only when it
        // touches a solid surface or a player - never in free air and never
        // displaced by a bouncing physics body.
        const resolveBullet = (ws, bullet, ownerIdx) => {
            if (!bullet.active) return;
            const bcfg = WEAPON_CONFIG[bullet.weaponKey] || WEAPON_CONFIG.SCRAP_RIFLE;
            const havBody = bullet.body && bullet.body.prev;
            const ax = havBody ? bullet.body.prev.x : bullet.x;
            const ay = havBody ? bullet.body.prev.y : bullet.y;
            const bx = bullet.x;
            const by = bullet.y;
            const dx = bx - ax;
            const dy = by - ay;

            // Spawn grace (skip): let an explosive clear the launch
            // position before it can detonate on geometry it was spawned
            // overlapping. Mirrors server.mjs's skip counter. While skipping we
            // still let the physics body fly; we just don't resolve contacts yet.
            if (bullet.skip && bullet.skip > 0) {
                bullet.skip--;
                return;
            }

            // 1) Player contact (tunneling-safe distance to travelled segment).
            //    For a local bullet (ownerIdx set) any other alive player; for a
            //    remote bullet (ownerIdx null) only the local player is simulated
            //    on this client.
            let hitPlayer = null;
            const playerCount = ownerIdx === null ? 1 : this.players.length;
            for (let j = 0; j < playerCount; j++) {
                if (ownerIdx !== null && j === ownerIdx) continue;
                const p = this.players[j];
                if (!p.isAlive) continue;
                const px = p.sprite.x;
                const py = p.sprite.y - 8;
                let t = 0;
                const len2 = dx * dx + dy * dy;
                if (len2 > 0) {
                    t = Phaser.Math.Clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
                }
                const cx = ax + t * dx;
                const cy = ay + t * dy;
                const ex = px - cx;
                const ey = py - cy;
                if (ex * ex + ey * ey < 22 * 22) { hitPlayer = p; break; }
            }

            // 2) Surface contact (segment vs solid rect). Bomb explodes at the
            //    contact point; normal bullets stop so they don't fly through.
            //    Skipped on the bullet's own birth frame so a shot that spawns
            //    right next to a wall isn't instantly vaporized before it can
            //    visibly leave the gun (and so close-range bombs don't detonate
            //    point-blank on the thrower due to wall adjacency).
            const firstFrame = this.time.now === bullet.born;
            let hitSurface = false;
            if (!firstFrame && (dx !== 0 || dy !== 0)) {
                for (const r of this.solidRects) {
                    if (segRect(ax, ay, bx, by, r.x, r.y, r.w, r.h)) { hitSurface = true; break; }
                }
            }

            // In online mode the closest proxy for ANY contact is the server's
            // own simulation: it broadcasts ONE authoritative 'boom' (same for
            // the shooter and the opponent) at ITS impact point. Rendering a
            // client-side blast here as well makes one bomb explode twice at
            // (possibly different) spots when the two ballistic sims diverge
            // (e.g. a corner clipped by one but not the other). So contact just
            // stops the flying bullet; the blast comes from the server ack.
            if (hitPlayer) {
                if (ownerIdx !== null) hitPlayer.lastHitFrom = ownerIdx;
                if (bullet.explosive) {
                    if (this.gameMode !== 'online') {
                        ws.createExplosion(bx, by, bullet.explosionRadius, bullet.damage, ownerIdx);
                    }
                } else {
                    // In online mode damage stays a prediction; only the
                    // server-authoritative hp-update / elim may kill us.
                    hitPlayer.takeDamage(bullet.damage, this.gameMode !== 'online');
                    this.spawnImpact(bx, by, bcfg.color, false);
                    if (hitPlayer === this.players[0]) {
                        this.showHitMarker(bx, by, 0xff5555);
                    } else if (ownerIdx === 0) {
                        this.showHitMarker(bx, by, 0xffee88);
                        const audio = this.registry.get('sound');
                        if (audio) audio.hitmarker();
                    }
                }
                ws.deactivateBullet(bullet);
            } else if (hitSurface) {
                if (bullet.explosive) {
                    if (this.gameMode !== 'online') {
                        ws.createExplosion(bx, by, bullet.explosionRadius, bullet.damage, ownerIdx);
                    }
                } else {
                    this.spawnImpact(bx, by, bcfg.color, true);
                }
                ws.deactivateBullet(bullet);
            } else if (bx < 0 || bx > this.mapData.width * 32 || by < 0 || by > this.mapData.height * 32) {
                // Left the map bounds - explode if explosive, otherwise despawn.
                if (bullet.explosive && this.gameMode !== 'online') {
                    ws.createExplosion(bx, by, bullet.explosionRadius, bullet.damage, ownerIdx);
                }
                ws.deactivateBullet(bullet);
            }
        };

        for (let i = 0; i < this.weapons.length; i++) {
            const ws = this.weapons[i];
            ws.projectiles.children.each((bullet) => resolveBullet(ws, bullet, i));
            if (this.gameMode === 'online') {
                // Remote bullets are simulated only against the local player (0).
                ws.remoteProjectiles.children.each((bullet) => resolveBullet(ws, bullet, null));
            }
        }
        this.drawBulletTrails();

        // --- RADIATION ---
        // Local modes simulate exposure + damage here with delta time. Online
        // the server owns rad damage and streams exposure in HP snapshots, so
        // the meter stays in sync with the authority.
        const storm = this.isStormActive();
        if (this.gameMode !== 'online') {
            const dt = delta / 1000;
            const mult = storm ? RAD_CONFIG.STORM_MULTIPLIER : 1;
            for (const player of this.players) {
                if (!player.isAlive) continue;
                let inZone = false;
                for (const zone of this.radZones) {
                    if (zone.bounds.contains(player.sprite.x, player.sprite.y)) { inZone = true; break; }
                }
                // Storms contaminate the whole map; zones contaminate locally.
                // Both raise exposure (storms at 2x), damage scales with exposure.
                if (inZone || storm) {
                    player.radExposure = Math.min(
                        RAD_CONFIG.MAX_EXPOSURE,
                        player.radExposure + RAD_CONFIG.EXPOSURE_RATE * mult * dt
                    );
                } else {
                    player.radExposure = Math.max(0, player.radExposure - RAD_CONFIG.EXPOSURE_DECAY * dt);
                }
                if (player.radExposure > 0) {
                    const severity = 0.5 + 0.5 * (player.radExposure / RAD_CONFIG.MAX_EXPOSURE);
                    player.applyRadiation(RAD_CONFIG.DAMAGE_PER_SECOND * severity * dt);
                }
            }
        }
        this.updateStormHud(storm);

        // --- UPDATE UI ---
        if (this.players[0]) {
            const p = this.players[0];
            const hp = Math.max(0, Math.ceil(p.health));
            this.healthBarFill.displayWidth = (hp / PLAYER_CONFIG.MAX_HEALTH) * 178;
            const hpColor = hp > 50 ? 0x44cc44 : (hp > 25 ? 0xccaa44 : 0xcc4444);
            this.healthBarFill.setFillStyle(hpColor);
            this.healthText.setText(hp);

            const radPct = Math.max(0, Math.min(1, (p.radExposure || 0) / RAD_CONFIG.MAX_EXPOSURE));
            const showRad = radPct > 0.01;
            this.radBarBg.setVisible(showRad);
            this.radBarFill.setVisible(showRad);
            this.radText.setVisible(showRad);
            if (showRad) {
                this.radBarFill.displayWidth = 178 * radPct;
                this.radBarFill.setFillStyle(
                    radPct > 0.66 ? 0xff4444 : (radPct > 0.33 ? 0xccdd44 : 0x44ff44)
                );
            }

            const ws = this.weapons[0];
            const mag = ws.mag[ws.currentWeapon];
            this.bigAmmo.setText(mag !== undefined ? mag + '' : '∞');
            if (ws.isReloadingWeapon) {
                this.bigAmmo.setColor('#ccaa44');
            } else if (mag === 0) {
                this.bigAmmo.setColor('#cc4444');
            } else {
                this.bigAmmo.setColor('#ffffff');
            }

            if (!this.reloadBarBg) {
                this.reloadBarBg = this.add.rectangle(this.bigAmmo.x + 15, this.bigAmmo.y - 16, 60, 6, 0x333333, 1).setOrigin(0, 0.5);
                this.reloadBarFill = this.add.rectangle(this.bigAmmo.x + 15, this.bigAmmo.y - 16, 58, 4, 0xccaa44, 1).setOrigin(0, 0.5).setVisible(false);
                this.reloadText = this.add.text(this.bigAmmo.x + 15, this.bigAmmo.y - 26, 'RELOADING', {
                    fontSize: '10px', fontFamily: 'monospace', color: '#ccaa44'
                }).setOrigin(0, 0.5).setVisible(false);
                this.ui.add([this.reloadBarBg, this.reloadBarFill, this.reloadText]);
                this.reloadBarBg.setVisible(false);
            }
            this.reloadBarBg.setVisible(ws.isReloadingWeapon);
            this.reloadBarFill.setVisible(ws.isReloadingWeapon);
            this.reloadText.setVisible(ws.isReloadingWeapon);
            if (ws.isReloadingWeapon) {
                this.reloadBarFill.displayWidth = 58 * ws.reloadProgress;
            }

            for (let s = 0; s < this.weaponSlots.length; s++) {
                const slot = this.weaponSlots[s];
                const active = slot.module.key === ws.currentWeapon;
                slot.module.bg.setFillStyle(active ? 0xccaa44 : 0x2a1a10, active ? 0.8 : 0.6);
                slot.module.bg.setStrokeStyle(2, active ? 0xffdd66 : 0x8a6a4a);
                const m = ws.mag[slot.module.key];
                slot.module.ammoLabel.setText(m !== undefined ? m + '' : '∞');
                if (active) {
                    const cfg = WEAPON_CONFIG[ws.currentWeapon];
                    p.currentWeaponKey = ws.currentWeapon;
                    p.weaponSprite.setTexture(cfg && cfg.sprite ? cfg.sprite : 'weapon_hand');
                }
            }

            const gReady = p.canGrapple;
            this.grappleCd.setText(gReady ? 'GRAPPLE READY' : 'GRAPPLE CD');
            this.grappleCd.setColor(gReady ? '#ccaa44' : '#664422');
        }

        // --- ONLINE: update remote players + broadcast local state ---
        if (this.gameMode === 'online' && this.net) {
            if (this.netConnected) {
                if (time - this.lastStateSend > 40) {
                    this.lastStateSend = time;
                    this.net.sendState(this.buildLocalState());
                }
            }
            for (const [, rp] of this.remotes) {
                rp.update(delta);
            }
            if (this.netStatus && this.netStatus.active) {
                this.netStatus.setPosition(GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT - 66);
            }
        }

        // --- MATCH TIMER (all modes): update the countdown and end the match
        // locally at 0 for practice/ffa so the ranking screen shows. Online is
        // authoritative for duration, so this is read-only there.
        if (this.gameStartTime && this.gameDuration && this.timerText && !this.matchOver) {
            const remaining = Math.max(0, Math.round((this.gameStartTime + this.gameDuration * 1000 - Date.now()) / 1000));
            const mm = String(Math.floor(remaining / 60)).padStart(2, '0');
            const ss = String(remaining % 60).padStart(2, '0');
            this.timerText.setText(`${mm}:${ss}`);
            if (this.gameMode !== 'online' && remaining <= 0) {
                this.endLocalMatch();
            }
        }
    }

    // Shared storm window: identical to the server's calculation so local and
    // online damage multipliers line up. Storms hit late in each cycle, never
    // at match start.
    isStormActive() {
        if (!this.gameStartTime) return false;
        const elapsed = (Date.now() - this.gameStartTime) / 1000;
        if (elapsed <= 0) return false;
        return (elapsed % RAD_CONFIG.STORM_INTERVAL) >= (RAD_CONFIG.STORM_INTERVAL - RAD_CONFIG.STORM_DURATION);
    }

    updateStormHud(storm) {
        if (!this.stormOverlay) return;
        if (storm === this.isStorming) return;
        this.isStorming = storm;
        this.stormOverlay.setVisible(storm);
        this.stormBanner.setVisible(storm);
        if (storm) {
            this.startStormVisuals();
            this.pushKillFeed('RAD STORM - get out of the glow');
        } else {
            this.stopStormVisuals();
        }
    }

    startStormVisuals() {
        this.stormOverlay.setAlpha(0.06);
        if (this.stormPulse) this.stormPulse.stop();
        this.stormPulse = this.tweens.add({
            targets: this.stormOverlay,
            alpha: { from: 0.05, to: 0.13 },
            duration: 900,
            yoyo: true,
            repeat: -1,
            ease: 'Sine.easeInOut',
        });
        this.stormMotes = [];
        for (let i = 0; i < 26; i++) {
            const mote = this.add.circle(
                Math.random() * GAME_CONFIG.WIDTH,
                Math.random() * GAME_CONFIG.HEIGHT,
                1 + Math.random() * 2,
                0x66ff44,
                0.2 + Math.random() * 0.35
            ).setScrollFactor(0).setDepth(191).setBlendMode(Phaser.BlendModes.ADD);
            this.stormMotes.push({
                img: mote,
                vx: 60 + Math.random() * 110,
                vy: 10 + Math.random() * 40,
            });
        }
        this.nextLightningAt = this.time.now + 1200;
    }

    stopStormVisuals() {
        if (this.stormPulse) { this.stormPulse.stop(); this.stormPulse = null; }
        if (this.stormMotes) {
            for (const m of this.stormMotes) m.img.destroy();
            this.stormMotes = [];
        }
        this.stormOverlay.setAlpha(0.06);
    }

    updateStormVisuals(dt) {
        if (!this.isStorming || !this.stormMotes) return;
        for (const m of this.stormMotes) {
            m.img.x += m.vx * dt;
            m.img.y += m.vy * dt;
            if (m.img.x > GAME_CONFIG.WIDTH + 6) {
                m.img.x = -6;
                m.img.y = Math.random() * GAME_CONFIG.HEIGHT;
            }
            if (m.img.y > GAME_CONFIG.HEIGHT + 6) m.img.y = -6;
        }
        if (this.time.now >= this.nextLightningAt) {
            this.lightningFlash();
            this.nextLightningAt = this.time.now + 2500 + Math.random() * 4500;
        }
    }

    lightningFlash() {
        const flash = this.add.rectangle(
            GAME_CONFIG.WIDTH / 2, GAME_CONFIG.HEIGHT / 2,
            GAME_CONFIG.WIDTH, GAME_CONFIG.HEIGHT, 0xd8ffe0, 0.14
        ).setScrollFactor(0).setDepth(192);
        this.tweens.add({
            targets: flash,
            alpha: 0,
            duration: 240,
            ease: 'Quad.easeOut',
            onComplete: () => flash.destroy(),
        });
    }
}