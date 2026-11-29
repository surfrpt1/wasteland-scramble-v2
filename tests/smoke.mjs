import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
    return new Promise((resolve, reject) => {
        const srv = createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

function connect(url) {
    return new Promise((resolve, reject) => {
        const s = io(url, { transports: ['websocket'], timeout: 5000, reconnection: false });
        const t = setTimeout(() => reject(new Error('connect timeout')), 8000);
        s.once('connect', () => { clearTimeout(t); resolve(s); });
        s.once('connect_error', (e) => { clearTimeout(t); reject(e); });
    });
}

function waitFor(socket, event, ms = 15000) {
    return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
        socket.once(event, (data) => { clearTimeout(t); resolve(data); });
    });
}

async function main() {
    const port = await freePort();
    const server = spawn(process.execPath, ['server.mjs'], {
        env: { ...process.env, PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    server.stdout.on('data', (d) => { out += d; });
    server.stderr.on('data', (d) => { out += d; });

    const sockets = [];
    try {
        for (let i = 0; i < 50 && !out.includes('server listening'); i++) await sleep(100);
        assert.ok(out.includes('server listening'), `server failed to start:\n${out}`);

        const url = `http://127.0.0.1:${port}`;
        const a = await connect(url);
        const b = await connect(url);
        sockets.push(a, b);

        const joinA = waitFor(a, 'match-joined');
        a.emit('join-room', 'smoke', () => {});
        const ja = await joinA;
        assert.equal(ja.room, 'smoke');
        assert.equal(ja.playerIndex, 0);

        const joinB = waitFor(b, 'match-joined');
        b.emit('join-room', 'smoke', () => {});
        const jb = await joinB;
        assert.equal(jb.playerIndex, 1);

        const rooms = await new Promise((resolve) => a.emit('list-rooms', resolve));
        const room = rooms.find((r) => r.name === 'smoke');
        assert.ok(room, 'room missing from list-rooms');
        assert.equal(room.players, 2);
        assert.equal(room.gameState, 'waiting');

        const started = waitFor(a, 'game-start');
        a.emit('start-game');
        const countdowns = [];
        for (let i = 0; i < 5; i++) countdowns.push((await waitFor(a, 'countdown', 12000)).seconds);
        assert.deepEqual(countdowns, [5, 4, 3, 2, 1]);
        const start = await started;
        assert.equal(start.gameDuration, 600);

        const ticker = setInterval(() => {
            a.emit('player-state', { x: 400, y: 500, angle: 0, facingRight: true, weapon: 'SCRAP_RIFLE' });
            b.emit('player-state', { x: 900, y: 500, angle: Math.PI, facingRight: false, weapon: 'SCRAP_RIFLE' });
        }, 40);

        const world = await waitFor(b, 'world-state');
        clearInterval(ticker);
        const seen = world.find((p) => p.id === a.id);
        assert.ok(seen, 'world-state missing peer');
        assert.ok(Math.abs(seen.x - 400) < 1, `peer x drifted: ${seen.x}`);
        assert.equal(seen.health, 100);

        console.log('SMOKE OK: room join, countdown, game-start, world-state relay');
    } catch (e) {
        e.message += `\n--- server log ---\n${out}`;
        throw e;
    } finally {
        for (const s of sockets) s.close();
        server.kill();
        await sleep(200);
    }
}

main().then(
    () => process.exit(0),
    (e) => {
        console.error('SMOKE FAIL:', e.message);
        process.exit(1);
    },
);