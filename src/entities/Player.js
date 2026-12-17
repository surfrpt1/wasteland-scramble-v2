import Phaser from 'phaser';
import { PLAYER_CONFIG, GRAPPLE_CONFIG, COLORS } from '../utils/constants.js';

export class Player {
    constructor(scene, x, y, playerId = 0) {
        this.scene = scene;
        this.playerId = playerId;        this.health = PLAYER_CONFIG.MAX_HEALTH;
        this.radExposure = 0;
        this.isAlive = true;
        this.canGrapple = true;
        this.grappleActive = false;
        this.grapplePoint = null;
        this.isWallClinging = false;
        this.wallClingTimer = 0;
        this.isSliding = false;
        this.slideBuffUntil = 0;
        this.speedMult = 1;
        this.facingRight = true;
        this.lastJumpState = false;
        this.prevJumpDown = false;
        this.prevUpDown = false;
        this.lastGroundedAt = 0;
        this.jumpBufferedUntil = 0;
        this.spawnShieldUntil = 0;
        this.hp = PLAYER_CONFIG.MAX_HEALTH;

        // Character sprite - generated per player
        this.sprite = scene.physics.add.sprite(x, y, `char_${playerId}`);
        this.sprite.setSize(PLAYER_CONFIG.WIDTH, PLAYER_CONFIG.HEIGHT);
        this.sprite.setOffset((40 - PLAYER_CONFIG.WIDTH) / 2, 56 - PLAYER_CONFIG.HEIGHT);
        this.sprite.setBounce(0);
        this.sprite.setCollideWorldBounds(true);
        this.sprite.setDepth(10);
        this.sprite.playerRef = this;

        // Weapon visible on player (attached, rotates with aim)
        this.weaponSprite = scene.add.image(x, y, 'weapon_hand');
        this.weaponSprite.setDepth(11);
        this.currentWeaponKey = 'SCRAP_RIFLE';

        // Grapple line
        this.grappleLine = scene.add.graphics();
        this.grappleLine.setDepth(9);

        // Health bar above head
        this.hpBar = scene.add.graphics();
        this.hpBar.setDepth(20);

        // Dead overlay
        this.deadTint = 0x555555;
    }

    // Convenience accessor for the shared procedural sound manager.
    get audio() {
        if (!this._audio) this._audio = this.scene.registry.get('sound');
        return this._audio;
    }

    update(cursors, pointer, time, ctl) {
        if (!this.isAlive) return;

        // ctl = explicit touch/override state (booleans). Merge with keyboard.
        // Do NOT mutate Phaser Key objects (their isDown is reset by the keyboard
        // plugin each frame, which is why on-screen touch movement never stuck).
        const m = {
            left: !!(ctl && ctl.left) || !!(cursors && cursors.left && cursors.left.isDown),
            right: !!(ctl && ctl.right) || !!(cursors && cursors.right && cursors.right.isDown),
            wallCling: !!(cursors && cursors.wallCling && cursors.wallCling.isDown),
            slide: !!(cursors && cursors.slide && cursors.slide.isDown),
        };
        // Jump edge detection (fires once per press). Works for real keyboard
        // keys AND bots' synthetic cursor objects, which only expose isDown.
        let jumpEdge = !!(ctl && ctl.jump);
        if (cursors) {
            const jumpDownNow = !!(cursors.jump && cursors.jump.isDown);
            const upDownNow = !!(cursors.up && cursors.up.isDown);
            if (jumpDownNow && !this.prevJumpDown) jumpEdge = true;
            if (upDownNow && !this.prevUpDown) jumpEdge = true;
            this.prevJumpDown = jumpDownNow;
            this.prevUpDown = upDownNow;
        }
        const jumpHeld = !!(ctl && ctl.jumpHeld) || !!(cursors && cursors.jump && cursors.jump.isDown);

        this.handleMovement(m, jumpEdge, jumpHeld, time);
        this.handleGrapple(pointer);
        this.handleWallCling(m);
        this.handleSlide(m, time);
        this.updateWeapon(pointer);
        this.updateBars();
        this.updateGrappleLine();
    }

    handleMovement(m, jumpEdge, jumpHeld, time) {
        if (this.isSliding) return;

        const body = this.sprite.body;
        const onGround = body.blocked.down || body.touching.down;
        if (onGround) this.lastGroundedAt = time;
        const speed = PLAYER_CONFIG.SPEED * this.speedMult * (onGround ? 1 : 0.85);

        if (this.grappleActive && this.grapplePoint) {
            // Grapple pulls toward point
            const dx = this.grapplePoint.x - this.sprite.x;
            const dy = this.grapplePoint.y - this.sprite.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > 16) {
                const nx = dx / dist;
                const ny = dy / dist;
                body.setVelocity(
                    nx * GRAPPLE_CONFIG.PULL_FORCE,
                    Math.min(ny * GRAPPLE_CONFIG.PULL_FORCE, 900)
                );
            } else {
                this.releaseGrapple();
            }
            this.facingRight = dx > 0;
            this.sprite.setFlipX(!this.facingRight);
            return;
        }

        // Horizontal
        if (m.left) {
            body.setVelocityX(-speed);
            this.facingRight = false;
            this.sprite.setFlipX(true);
        } else if (m.right) {
            body.setVelocityX(speed);
            this.facingRight = true;
            this.sprite.setFlipX(false);
        } else if (!this.isWallClinging) {
            body.setVelocityX(body.velocity.x * 0.8);
        }

        // Jump with input buffering (press just before landing still jumps)
        // and coyote time (a jump just after walking off a ledge still fires).
        if (jumpEdge) this.jumpBufferedUntil = time + PLAYER_CONFIG.JUMP_BUFFER_MS;
        const canJump = onGround || this.isWallClinging ||
            (time - this.lastGroundedAt <= PLAYER_CONFIG.COYOTE_MS);
        const wantsJump = this.jumpBufferedUntil && time <= this.jumpBufferedUntil;
        if (wantsJump && canJump) {
            this.jumpBufferedUntil = 0;
            let jf = PLAYER_CONFIG.JUMP_FORCE;
            if (this.isWallClinging) {
                const wallDir = body.blocked.left ? 1 : -1;
                body.setVelocityX(wallDir * PLAYER_CONFIG.SPEED * 1.5);
                body.setAllowGravity(true);
                this.isWallClinging = false;
            }
            body.setVelocityY(jf);
            if (this.audio) this.audio.jump();
        }
    }

    handleGrapple(pointer) {
        if (!this.isAlive || !pointer) return;

        // Detect right-click PRESS edge (not held) to fire grapple once
        const rbd = (typeof pointer.rightButtonDown === 'function') ? pointer.rightButtonDown() : false;

        if (rbd && this.canGrapple && !this.grappleActive) {
            const targetX = pointer.worldX;
            const targetY = pointer.worldY;
            const dx = targetX - this.sprite.x;
            const dy = targetY - this.sprite.y;
            const dist = Math.sqrt(dx * dx + dy * dy);

            if (dist <= GRAPPLE_CONFIG.MAX_DISTANCE) {
                this.grappleActive = true;
                this.canGrapple = false;
                this.grapplePoint = { x: targetX, y: targetY };
                if (this.audio) this.audio.grapple();
                this.grappleTimeout = this.scene.time.delayedCall(1200, () => {
                    this.releaseGrapple();
                });
                this.scene.time.delayedCall(GRAPPLE_CONFIG.COOLDOWN, () => {
                    this.canGrapple = true;
                });
                return;
            }
        }

        // Release grapple on right-click release OR when arrived/out of range is handled in movement
    }

    releaseGrapple() {
        this.grappleActive = false;
        this.grapplePoint = null;
        this.grappleLine.clear();
        if (this.grappleTimeout) { this.grappleTimeout.remove(); this.grappleTimeout = null; }
    }

    fireGrapple(targetX, targetY) {
        if (!this.isAlive || !this.canGrapple || this.grappleActive) return;
        const dx = targetX - this.sprite.x;
        const dy = targetY - this.sprite.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > GRAPPLE_CONFIG.MAX_DISTANCE) return;
        this.grappleActive = true;
        this.canGrapple = false;
        this.grapplePoint = { x: targetX, y: targetY };
        if (this.audio) this.audio.grapple();
        this.grappleTimeout = this.scene.time.delayedCall(1200, () => {
            this.releaseGrapple();
        });
        this.scene.time.delayedCall(GRAPPLE_CONFIG.COOLDOWN, () => {
            this.canGrapple = true;
        });
    }

    handleWallCling(m) {
        const body = this.sprite.body;
        const againstWall = body.blocked.left || body.blocked.right;
        const inAir = !body.blocked.down && !body.touching.down;
        const wallClingPressed = m.wallCling;

        if (wallClingPressed && againstWall && inAir && !this.isWallClinging) {
            this.isWallClinging = true;
            body.setVelocityY(PLAYER_CONFIG.WALL_CLING_FALL_SPEED);
            body.setAllowGravity(false);
            if (this.audio) this.audio.wallCling();
            this.wallClingTimer = this.scene.time.delayedCall(
                PLAYER_CONFIG.WALL_CLING_DURATION,
                () => { if (this.isWallClinging) { this.isWallClinging = false; body.setAllowGravity(true); } }
            );
        }

        if (this.isWallClinging && (!againstWall || body.blocked.down || !wallClingPressed)) {
            this.isWallClinging = false;
            body.setAllowGravity(true);
            if (this.wallClingTimer) { this.wallClingTimer.remove(); this.wallClingTimer = 0; }
        }
    }

    handleSlide(m, time) {
        const body = this.sprite.body;
        const onGround = body.blocked.down || body.touching.down;
        const slideKey = m.slide;

        if (slideKey && onGround && !this.isSliding) {
            this.isSliding = true;
            this.slideBuffUntil = this.scene.time.now + PLAYER_CONFIG.SLIDE_QUICKDRAW_MS;
            const dir = this.facingRight ? 1 : -1;
            body.setVelocityX(dir * PLAYER_CONFIG.SLIDE_SPEED);
            this.sprite.setAlpha(0.7);
            // Combat payoff: a slide is also a rushed reload and a tight-aim
            // window (see getSpreadMultiplier), so it is an aggressive dodge.
            const ws = this.scene.weapons && this.scene.weapons[this.playerId];
            if (ws && ws.rushReload) ws.rushReload(PLAYER_CONFIG.SLIDE_RELOAD_RUSH);
            if (this.scene.smokePuff) {
                this.scene.smokePuff(this.sprite.x - dir * 10, this.sprite.y + 12, 3, 7);
            }
            this.scene.time.delayedCall(PLAYER_CONFIG.SLIDE_DURATION, () => {
                this.isSliding = false;
                this.sprite.setAlpha(1);
            });
        }
    }

    // Aim tightness while clinging or just after a slide. Only affects this
    // client's shot angles, which the server accepts as-is, so it works in
    // offline and online modes alike.
    getSpreadMultiplier() {
        if (this.isWallClinging) return PLAYER_CONFIG.CLING_SPREAD_MULT;
        const now = this.scene && this.scene.time ? this.scene.time.now : 0;
        if (this.isSliding || now < this.slideBuffUntil) return PLAYER_CONFIG.SLIDE_SPREAD_MULT;
        return 1;
    }

    setWeapon(key) {
        this.currentWeaponKey = key;
        const configs = this.scene.weaponConfigs || {};
        const cfg = configs[key];
        const tex = cfg && cfg.sprite ? cfg.sprite : 'weapon_hand';
        this.weaponSprite.setTexture(tex);
    }

    updateWeapon(pointer) {
        if (!this.weaponSprite) return;
        const wx = this.sprite.x;
        const wy = this.sprite.y - 8;

        this.weaponSprite.setPosition(wx, wy);

        if (pointer && pointer.worldX !== undefined) {
            const angle = Phaser.Math.Angle.Between(
                wx, wy, pointer.worldX, pointer.worldY
            );
            this.weaponSprite.setRotation(angle);
            this.weaponSprite.setFlipY(Math.abs(angle) > Math.PI / 2);
        } else {
            this.weaponSprite.setRotation(this.facingRight ? 0 : Math.PI);
        }
        this.weaponSprite.setVisible(this.isAlive);
    }

    updateGrappleLine() {
        this.grappleLine.clear();
        if (!this.grappleActive || !this.grapplePoint) return;
        this.grappleLine.lineStyle(GRAPPLE_CONFIG.WIDTH, COLORS.GRAPPLE, 0.85);
        this.grappleLine.lineBetween(
            this.sprite.x, this.sprite.y - 10,
            this.grapplePoint.x, this.grapplePoint.y
        );
        this.grappleLine.fillStyle(COLORS.GRAPPLE, 1);
        this.grappleLine.fillCircle(this.grapplePoint.x, this.grapplePoint.y, 4);
    }

    updateBars() {
        this.hpBar.clear();
        const x = this.sprite.x - 18;
        const yTop = this.sprite.y - 34;

        // Health
        this.hpBar.fillStyle(0x000000, 0.7);
        this.hpBar.fillRect(x, yTop, 36, 5);
        const hpPct = Math.max(0, this.health / PLAYER_CONFIG.MAX_HEALTH);
        const hpColor = hpPct > 0.5 ? 0x44cc44 : (hpPct > 0.25 ? 0xccaa44 : 0xcc4444);
        this.hpBar.fillStyle(hpColor, 1);
        this.hpBar.fillRect(x, yTop, 36 * hpPct, 5);
    }

    takeDamage(amount, allowDeath = true) {
        if (!this.isAlive) return;
        if (this.scene.time.now < this.spawnShieldUntil) return;
        this.health -= amount;
        this.sprite.setTint(0xff5555);
        // Only the human's hurt sound plays; bots take silent damage so the
        // audio mix doesn't turn into a wall of noise in a busy firefight.
        const isLocal = this.scene.players && this.scene.players[0] === this;
        if (isLocal) {
            if (this.audio) this.audio.hurt();
            if (this.scene.flashDamage) this.scene.flashDamage();
        }
        this.scene.time.delayedCall(100, () => {
            if (this.sprite.active) this.sprite.clearTint();
        });
        if (this.health <= 0) {
            // Online, the server is the only authority allowed to kill a
            // player. Local hit prediction may still flash/hurt but clamps at
            // 1 HP so a diverged client sim cannot trigger a ghost death.
            if (allowDeath) this.die('combat');
            else this.health = 1;
        }
    }

    // Radiation bypasses the normal damage tint/sound (it would fire every
    // frame); the HUD rad meter is the feedback channel instead.
    applyRadiation(amount) {
        if (!this.isAlive || amount <= 0) return;
        this.health -= amount;
        if (this.health <= 0) this.die('radiation');
    }

    activateSpawnShield() {
        this.spawnShieldUntil = this.scene.time.now + PLAYER_CONFIG.SPAWN_SHIELD_MS;
        if (!this.sprite || !this.sprite.active) return;
        this.sprite.setAlpha(0.55);
        this.scene.tweens.add({
            targets: this.sprite,
            alpha: 1,
            duration: 130,
            yoyo: true,
            repeat: 4,
            onComplete: () => {
                if (this.sprite && this.sprite.active) this.sprite.setAlpha(1);
            },
        });
    }

    die(cause) {
        if (!this.isAlive) return;
        this.isAlive = false;
        this.sprite.setTint(0x666666);
        this.sprite.body.enable = false;
        this.weaponSprite.setVisible(false);
        this.grappleLine.clear();
        this.hpBar.clear();
        if (this.audio) this.audio.death();
        this.scene.events.emit('playerDied', this, cause);
        // Once the match is over, deaths are final (no respawn under the
        // rankings overlay).
        this.scene.time.delayedCall(3000, () => {
            if (!this.scene.matchOver) this.respawn();
        });
    }

    respawn() {
        if (this.scene.matchOver) return;
        const spawns = this.scene.mapData.spawnPoints;

        // Prefer the spawn point farthest from living enemies so you don't
        // respawn inside someone's crosshair.
        const enemies = (this.scene.players || []).filter((p) => p !== this && p.isAlive);
        if (this.scene.remotes) {
            for (const rp of this.scene.remotes.values()) {
                if (rp.alive && rp.sprite) enemies.push(rp);
            }
        }
        let spawn = spawns[0];
        let bestScore = -1;
        for (const s of spawns) {
            let minDist = Infinity;
            for (const e of enemies) {
                const d = Phaser.Math.Distance.Between(s.x, s.y, e.sprite.x, e.sprite.y);
                if (d < minDist) minDist = d;
            }
            const score = (minDist === Infinity ? 5000 : minDist) + Math.random() * 40;
            if (score > bestScore) { bestScore = score; spawn = s; }
        }

        this.health = PLAYER_CONFIG.MAX_HEALTH;
        this.radExposure = 0;
        this.isAlive = true;
        this.sprite.body.enable = true;
        this.sprite.clearTint();
        this.sprite.setAlpha(1);
        this.sprite.setPosition(spawn.x, spawn.y);
        this.sprite.body.setVelocity(0, 0);
        this.weaponSprite.setVisible(true);
        this.releaseGrapple();
        this.activateSpawnShield();
        this.scene.events.emit('playerRespawned', this, spawn.x, spawn.y);
    }

    destroy() {
        if (this.sprite) this.sprite.destroy();
        if (this.weaponSprite) this.weaponSprite.destroy();
        if (this.grappleLine) this.grappleLine.destroy();
        if (this.hpBar) this.hpBar.destroy();
    }
}
