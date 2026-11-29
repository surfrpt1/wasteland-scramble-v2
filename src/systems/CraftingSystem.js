import { CRAFT_CONFIG, GAME_CONFIG } from '../utils/constants.js';

// Mid-match scrap bench: kills earn scrap, and scrap buys client-side
// upgrades (reload, magazine, movement). Damage and HP stay server-owned, so
// this needs no network changes and behaves identically offline and online.
export class CraftingSystem {
    constructor(scene) {
        this.scene = scene;
        this.scrap = CRAFT_CONFIG.STARTING_SCRAP;
        this.levels = {};
        for (const key of Object.keys(CRAFT_CONFIG.UPGRADES)) this.levels[key] = 0;
        this.isOpen = false;
        this.rows = [];

        this.createHud();
        this.createBench();

        const kb = scene.input.keyboard;
        kb.on('keydown-B', () => this.toggle());
        kb.on('keydown-ONE', () => { if (this.isOpen) this.buy('RELOAD'); });
        kb.on('keydown-TWO', () => { if (this.isOpen) this.buy('MAG'); });
        kb.on('keydown-THREE', () => { if (this.isOpen) this.buy('SPEED'); });
    }

    get audio() {
        return this.scene.registry.get('sound');
    }

    createHud() {
        const H = GAME_CONFIG.HEIGHT;
        this.hud = this.scene.add.text(14, H - 62, '', {
            fontSize: '12px', fontFamily: 'monospace', color: '#ccaa44',
            backgroundColor: '#00000088',
        }).setScrollFactor(0).setDepth(200);
        this.scene.ui.add(this.hud);
        this.hudRect = { x: 8, y: H - 66, w: 230, h: 20 };
        this.refreshHud();

        // Tapping the readout opens the bench (touch-friendly; B on desktop).
        this.scene.input.on('pointerup', (pointer) => {
            if (this.scene.pauseUI || this.scene.matchOver) return;
            const r = this.hudRect;
            if (pointer.x >= r.x && pointer.x <= r.x + r.w &&
                pointer.y >= r.y && pointer.y <= r.y + r.h) {
                this.toggle();
            }
        });
    }

    createBench() {
        const W = GAME_CONFIG.WIDTH;
        const H = GAME_CONFIG.HEIGHT;
        const bench = this.scene.add.container(0, 0).setScrollFactor(0).setDepth(400).setVisible(false);
        this.bench = bench;

        const dim = this.scene.add.rectangle(W / 2, H / 2, W, H, 0x000000, 0.55);
        const panel = this.scene.add.rectangle(W / 2, H / 2, 680, 420, 0x1a0f08, 0.97)
            .setStrokeStyle(2, 0xccaa44);
        this.benchTitle = this.scene.add.text(W / 2, H / 2 - 172, 'SCRAP BENCH', {
            fontSize: '30px', fontFamily: 'monospace', color: '#ffcc44', fontStyle: 'bold',
        }).setOrigin(0.5);
        this.benchScrap = this.scene.add.text(W / 2, H / 2 - 136, '', {
            fontSize: '15px', fontFamily: 'monospace', color: '#e0d0c0',
        }).setOrigin(0.5);
        bench.add([dim, panel, this.benchTitle, this.benchScrap]);

        const order = Object.keys(CRAFT_CONFIG.UPGRADES);
        order.forEach((key, i) => {
            const cfg = CRAFT_CONFIG.UPGRADES[key];
            const y = H / 2 - 74 + i * 84;
            const bg = this.scene.add.rectangle(W / 2, y, 600, 72, 0x2a1a10, 0.9)
                .setStrokeStyle(1, 0x8a6a4a);
            const name = this.scene.add.text(W / 2 - 280, y - 22, `${i + 1}. ${cfg.name}`, {
                fontSize: '17px', fontFamily: 'monospace', color: '#ffdd88', fontStyle: 'bold',
            });
            const desc = this.scene.add.text(W / 2 - 280, y + 4, cfg.desc, {
                fontSize: '12px', fontFamily: 'monospace', color: '#9a8a72',
            });
            const level = this.scene.add.text(W / 2 + 280, y - 22, '', {
                fontSize: '14px', fontFamily: 'monospace', color: '#aaffaa', fontStyle: 'bold',
            }).setOrigin(1, 0);
            const cost = this.scene.add.text(W / 2 + 280, y + 4, '', {
                fontSize: '13px', fontFamily: 'monospace', color: '#ccaa44',
            }).setOrigin(1, 0);
            bench.add([bg, name, desc, level, cost]);
            this.rows.push({ key, bg, level, cost, y });
        });

        this.benchHint = this.scene.add.text(W / 2, H / 2 + 176,
            'PRESS 1/2/3 TO CRAFT  |  B OR ESC TO CLOSE', {
                fontSize: '12px', fontFamily: 'monospace', color: '#8a7a66',
            }).setOrigin(0.5);
        bench.add(this.benchHint);

        // Row clicks use the same manual bounds test as the other HUD buttons
        // (container-child hit testing is unreliable in this scene).
        this.scene.input.on('pointerdown', (pointer) => {
            if (!this.isOpen) return;
            for (const row of this.rows) {
                const cfg = CRAFT_CONFIG.UPGRADES[row.key];
                const half = 300;
                if (Math.abs(pointer.x - GAME_CONFIG.WIDTH / 2) <= half &&
                    Math.abs(pointer.y - row.y) <= 36) {
                    this.buy(row.key);
                    return;
                }
            }
        });

        this.refreshBench();
    }

    toggle() {
        if (this.isOpen) this.close();
        else this.open();
    }

    open() {
        if (this.scene.isPaused || this.scene.matchOver) return;
        this.isOpen = true;
        this.bench.setVisible(true);
        // The bench owns input while open; hide and disable touch controls so
        // taps on its rows cannot also trigger jump/fire.
        const tc = this.scene.touchControls;
        if (tc) {
            tc.disabled = true;
            this._tcWasVisible = tc.ui ? tc.ui.visible : false;
            if (tc.ui) tc.ui.setVisible(false);
        }
        this.refreshBench();
    }

    close() {
        if (!this.isOpen) return;
        this.isOpen = false;
        this.bench.setVisible(false);
        const tc = this.scene.touchControls;
        if (tc) {
            tc.disabled = false;
            if (tc.ui && this._tcWasVisible !== undefined) tc.ui.setVisible(this._tcWasVisible);
        }
    }

    addScrap(amount = CRAFT_CONFIG.SCRAP_PER_KILL) {
        this.scrap += amount;
        this.refreshHud();
        this.refreshBench();
        if (this.scene.showKillFeedText) this.scene.showKillFeedText(`+${amount} SCRAP`);
    }

    buy(key) {
        const cfg = CRAFT_CONFIG.UPGRADES[key];
        if (!cfg) return;
        const level = this.levels[key];
        if (level >= cfg.maxLevel) {
            this.flash('ALREADY MAXED');
            return;
        }
        if (this.scrap < cfg.cost) {
            this.flash('NEED MORE SCRAP');
            return;
        }
        this.scrap -= cfg.cost;
        this.levels[key] = level + 1;
        this.applyUpgrades(key);
        if (this.audio) this.audio.pickup();
        this.flash(`${cfg.name} LVL ${this.levels[key]}`);
        this.refreshHud();
        this.refreshBench();
    }

    flash(msg) {
        if (this.scene.showKillFeedText) this.scene.showKillFeedText(msg);
    }

    applyUpgrades(purchasedKey) {
        const ws = this.scene.weapons && this.scene.weapons[0];
        const player = this.scene.players && this.scene.players[0];
        if (ws) {
            ws.reloadMult = Math.max(0.35, 1 - 0.25 * this.levels.RELOAD);
            ws.magMult = 1 + 0.5 * this.levels.MAG;
            // Buying magazine capacity tops the current mags up to the new cap.
            if (purchasedKey === 'MAG' && ws.mag) {
                for (const key of Object.keys(ws.mag)) {
                    ws.mag[key] = ws.getMagCapacity(key);
                }
            }
        }
        if (player) player.speedMult = 1 + 0.08 * this.levels.SPEED;
    }

    refreshHud() {
        if (this.hud) this.hud.setText(`SCRAP ${this.scrap}  |  B: BENCH`);
    }

    refreshBench() {
        if (!this.bench) return;
        this.benchScrap.setText(`SCRAP: ${this.scrap}`);
        for (const row of this.rows) {
            const cfg = CRAFT_CONFIG.UPGRADES[row.key];
            const level = this.levels[row.key];
            const maxed = level >= cfg.maxLevel;
            row.level.setText(maxed ? 'MAX' : `LVL ${level}/${cfg.maxLevel}`);
            row.cost.setText(maxed ? 'MAXED' : `COST ${cfg.cost}`);
            const affordable = !maxed && this.scrap >= cfg.cost;
            row.bg.setFillStyle(affordable ? 0x35220f : 0x221610, 0.9);
            row.bg.setStrokeStyle(1, affordable ? 0xccaa44 : 0x5a4632);
            row.cost.setColor(affordable ? '#ffcc44' : '#8a7a66');
        }
    }
}