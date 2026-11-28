const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.static(path.join(__dirname, 'public')));

// ========== КОНФИГ ==========
const MAP_SIZE = 1000;
const PLAYER_RADIUS = 15;
const PLAYER_SPEED = 3;
const MAX_HP = 100;
const RESPAWN_TIME = 3000;

// 3 типа оружия
const WEAPONS = {
    pistol:  { name: 'Пистолет',  damage: 15, fireRate: 300,  bulletSpeed: 10, bulletSize: 4,  color: '#ffeb3b', spread: 0.05 },
    shotgun: { name: 'Дробовик',  damage: 10, fireRate: 800,  bulletSpeed: 9,  bulletSize: 3,  color: '#ff9800', spread: 0.3, pellets: 6 },
    sniper:  { name: 'Снайперка', damage: 70, fireRate: 1500, bulletSpeed: 20, bulletSize: 5,  color: '#00e5ff', spread: 0 }
};

// ========== СОСТОЯНИЕ ИГРЫ ==========
const players = new Map();   // ws -> playerData
const bullets = [];          // активные пули
let nextId = 1;

function createPlayer(ws) {
    return {
        id: nextId++,
        x: Math.random() * (MAP_SIZE - 100) + 50,
        y: Math.random() * (MAP_SIZE - 100) + 50,
        angle: 0,
        hp: MAX_HP,
        weapon: 'pistol',
        lastShot: 0,
        color: `hsl(${Math.floor(Math.random() * 360)}, 70%, 55%)`,
        name: 'Игрок ' + nextId,
        alive: true,
        ws
    };
}

// ========== ЛОГИКА ПУЛЬ ==========
function fireBullet(player) {
    const weapon = WEAPONS[player.weapon];
    const now = Date.now();
    if (now - player.lastShot < weapon.fireRate) return;
    player.lastShot = now;

    const pellets = weapon.pellets || 1;
    for (let i = 0; i < pellets; i++) {
        const spread = (Math.random() - 0.5) * weapon.spread * 2;
        const angle = player.angle + spread;
        bullets.push({
            x: player.x + Math.cos(angle) * (PLAYER_RADIUS + 5),
            y: player.y + Math.sin(angle) * (PLAYER_RADIUS + 5),
            vx: Math.cos(angle) * weapon.bulletSpeed,
            vy: Math.sin(angle) * weapon.bulletSpeed,
            damage: weapon.damage,
            ownerId: player.id,
            color: weapon.color,
            size: weapon.bulletSize,
            life: 120
        });
    }
}

// ========== ИГРОВОЙ ЦИКЛ ==========
function gameLoop() {
    // Обновляем пули
    for (let i = bullets.length - 1; i >= 0; i--) {
        const b = bullets[i];
        b.x += b.vx;
        b.y += b.vy;
        b.life--;

        // Выход за карту или истечение времени жизни
        if (b.life <= 0 || b.x < 0 || b.x > MAP_SIZE || b.y < 0 || b.y > MAP_SIZE) {
            bullets.splice(i, 1);
            continue;
        }

        // Проверка попадания по игрокам
        for (const p of players.values()) {
            if (p.id === b.ownerId || !p.alive) continue;
            const dx = p.x - b.x;
            const dy = p.y - b.y;
            if (dx * dx + dy * dy < (PLAYER_RADIUS + b.size) ** 2) {
                p.hp -= b.damage;
                bullets.splice(i, 1);

                if (p.hp <= 0) {
                    p.alive = false;
                    p.hp = 0;
                    // Респаун через RESPAWN_TIME
                    setTimeout(() => {
                        if (players.has(p.ws)) {
                            p.hp = MAX_HP;
                            p.alive = true;
                            p.x = Math.random() * (MAP_SIZE - 100) + 50;
                            p.y = Math.random() * (MAP_SIZE - 100) + 50;
                        }
                    }, RESPAWN_TIME);
                }
                break;
            }
        }
    }

    // Рассылаем состояние всем
    broadcastState();
}

function broadcastState() {
    const playerList = [];
    for (const p of players.values()) {
        playerList.push({
            id: p.id, x: p.x, y: p.y, angle: p.angle,
            hp: p.hp, color: p.color, name: p.name, alive: p.alive,
            weapon: p.weapon
        });
    }
    const bulletList = bullets.map(b => ({
        x: b.x, y: b.y, color: b.color, size: b.size
    }));

    const msg = JSON.stringify({
        type: 'state',
        players: playerList,
        bullets: bulletList
    });

    for (const p of players.values()) {
        if (p.ws.readyState === WebSocket.OPEN) {
            p.ws.send(msg);
        }
    }
}

// ========== ОБРАБОТКА ПОДКЛЮЧЕНИЙ ==========
wss.on('connection', (ws) => {
    const player = createPlayer(ws);
    players.set(ws, player);

    // Отправляем игроку его ID
    ws.send(JSON.stringify({ type: 'welcome', id: player.id }));

    ws.on('message', (raw) => {
        let data;
        try { data = JSON.parse(raw); } catch { return; }
        const p = players.get(ws);
        if (!p) return;

        switch (data.type) {
            case 'move':
                if (!p.alive) break;
                // Нормализуем вектор движения
                const len = Math.hypot(data.vx, data.vy);
                if (len > 0) {
                    p.x += (data.vx / len) * PLAYER_SPEED;
                    p.y += (data.vy / len) * PLAYER_SPEED;
                }
                p.x = Math.max(PLAYER_RADIUS, Math.min(MAP_SIZE - PLAYER_RADIUS, p.x));
                p.y = Math.max(PLAYER_RADIUS, Math.min(MAP_SIZE - PLAYER_RADIUS, p.y));
                break;

            case 'aim':
                p.angle = data.angle;
                break;

            case 'shoot':
                if (p.alive) fireBullet(p);
                break;

            case 'weapon':
                if (WEAPONS[data.weapon]) p.weapon = data.weapon;
                break;
        }
    });

    ws.on('close', () => {
        players.delete(ws);
    });
});

// Запуск игрового цикла (~60 FPS)
setInterval(gameLoop, 1000 / 60);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 Сервер запущен на порту ${PORT}`);
});
