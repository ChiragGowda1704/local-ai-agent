import { useEffect, useRef, useState } from 'react';
import './Pong.css';

const WIDTH = 960;
const HEIGHT = 540;
const PADDLE_WIDTH = 12;
const PADDLE_HEIGHT = 96;
const BALL_RADIUS = 9;
const WINNING_SCORE = 5;

type GameStatus = 'ready' | 'playing' | 'paused' | 'finished';

type GameState = {
  status: GameStatus;
  playerY: number;
  cpuY: number;
  ballX: number;
  ballY: number;
  ballVX: number;
  ballVY: number;
  playerScore: number;
  cpuScore: number;
};

function createGame(): GameState {
  return {
    status: 'ready',
    playerY: HEIGHT / 2,
    cpuY: HEIGHT / 2,
    ballX: WIDTH / 2,
    ballY: HEIGHT / 2,
    ballVX: 0,
    ballVY: 0,
    playerScore: 0,
    cpuScore: 0,
  };
}

function serve(game: GameState, direction: number) {
  game.ballX = WIDTH / 2;
  game.ballY = HEIGHT / 2;
  game.ballVX = direction * 390;
  game.ballVY = (Math.random() * 2 - 1) * 210;
}

export default function Pong() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<GameState>(createGame());
  const keysRef = useRef({ up: false, down: false });
  const [status, setStatus] = useState<GameStatus>('ready');
  const [score, setScore] = useState({ player: 0, cpu: 0 });

  useEffect(() => {
    const gameCanvas = canvasRef.current;
    if (!gameCanvas) return;
    const context = gameCanvas.getContext('2d');
    if (context === null) return;
    const activeCanvas: HTMLCanvasElement = gameCanvas;
    const drawingContext: CanvasRenderingContext2D = context;

    let frameId = 0;
    let previousTime = 0;
    const game = gameRef.current;

    function draw() {
      drawingContext.fillStyle = '#0c1415';
      drawingContext.fillRect(0, 0, WIDTH, HEIGHT);

      drawingContext.strokeStyle = 'rgba(204, 239, 218, 0.045)';
      drawingContext.lineWidth = 1;
      for (let x = 30; x < WIDTH; x += 30) {
        drawingContext.beginPath();
        drawingContext.moveTo(x, 0);
        drawingContext.lineTo(x, HEIGHT);
        drawingContext.stroke();
      }

      drawingContext.setLineDash([8, 13]);
      drawingContext.strokeStyle = 'rgba(190, 225, 203, 0.24)';
      drawingContext.lineWidth = 2;
      drawingContext.beginPath();
      drawingContext.moveTo(WIDTH / 2, 0);
      drawingContext.lineTo(WIDTH / 2, HEIGHT);
      drawingContext.stroke();
      drawingContext.setLineDash([]);

      drawingContext.fillStyle = '#c9f8d8';
      drawingContext.shadowColor = '#8fffb1';
      drawingContext.shadowBlur = 20;
      drawingContext.beginPath();
      drawingContext.roundRect(34, game.playerY - PADDLE_HEIGHT / 2, PADDLE_WIDTH, PADDLE_HEIGHT, 6);
      drawingContext.fill();

      drawingContext.fillStyle = '#9bc9ff';
      drawingContext.shadowColor = '#85baff';
      drawingContext.beginPath();
      drawingContext.roundRect(
        WIDTH - 34 - PADDLE_WIDTH,
        game.cpuY - PADDLE_HEIGHT / 2,
        PADDLE_WIDTH,
        PADDLE_HEIGHT,
        6,
      );
      drawingContext.fill();

      drawingContext.fillStyle = '#e9ffef';
      drawingContext.shadowColor = '#a8ffbf';
      drawingContext.shadowBlur = 24;
      drawingContext.beginPath();
      drawingContext.arc(game.ballX, game.ballY, BALL_RADIUS, 0, Math.PI * 2);
      drawingContext.fill();
      drawingContext.shadowBlur = 0;
    }

    function update(delta: number) {
      if (game.status !== 'playing') return;

      const step = Math.min(delta, 0.032);
      const playerSpeed = 520;
      if (keysRef.current.up) game.playerY -= playerSpeed * step;
      if (keysRef.current.down) game.playerY += playerSpeed * step;
      game.playerY = Math.max(PADDLE_HEIGHT / 2, Math.min(HEIGHT - PADDLE_HEIGHT / 2, game.playerY));

      const cpuTarget = game.ballX > WIDTH * 0.4 ? game.ballY : HEIGHT / 2;
      const cpuSpeed = 345;
      const cpuDifference = cpuTarget - game.cpuY;
      game.cpuY += Math.sign(cpuDifference) * Math.min(Math.abs(cpuDifference), cpuSpeed * step);
      game.cpuY = Math.max(PADDLE_HEIGHT / 2, Math.min(HEIGHT - PADDLE_HEIGHT / 2, game.cpuY));

      game.ballX += game.ballVX * step;
      game.ballY += game.ballVY * step;

      if (game.ballY - BALL_RADIUS <= 0 || game.ballY + BALL_RADIUS >= HEIGHT) {
        game.ballVY *= -1;
        game.ballY = Math.max(BALL_RADIUS, Math.min(HEIGHT - BALL_RADIUS, game.ballY));
      }

      const playerFace = 34 + PADDLE_WIDTH;
      const cpuFace = WIDTH - 34 - PADDLE_WIDTH;
      const hitPlayer =
        game.ballVX < 0 &&
        game.ballX - BALL_RADIUS <= playerFace &&
        game.ballX + BALL_RADIUS >= playerFace &&
        Math.abs(game.ballY - game.playerY) <= PADDLE_HEIGHT / 2 + BALL_RADIUS;
      const hitCpu =
        game.ballVX > 0 &&
        game.ballX + BALL_RADIUS >= cpuFace &&
        game.ballX - BALL_RADIUS <= cpuFace &&
        Math.abs(game.ballY - game.cpuY) <= PADDLE_HEIGHT / 2 + BALL_RADIUS;

      if (hitPlayer || hitCpu) {
        const paddleY = hitPlayer ? game.playerY : game.cpuY;
        const offset = (game.ballY - paddleY) / (PADDLE_HEIGHT / 2);
        const speed = Math.min(Math.hypot(game.ballVX, game.ballVY) * 1.045, 760);
        const angle = offset * (Math.PI / 3);
        const direction = hitPlayer ? 1 : -1;
        game.ballVX = direction * speed * Math.cos(angle);
        game.ballVY = speed * Math.sin(angle);
        game.ballX = hitPlayer ? playerFace + BALL_RADIUS : cpuFace - BALL_RADIUS;
      }

      if (game.ballX < -BALL_RADIUS || game.ballX > WIDTH + BALL_RADIUS) {
        const playerScored = game.ballX > WIDTH;
        if (playerScored) game.playerScore += 1;
        else game.cpuScore += 1;
        setScore({ player: game.playerScore, cpu: game.cpuScore });

        if (game.playerScore >= WINNING_SCORE || game.cpuScore >= WINNING_SCORE) {
          game.status = 'finished';
          setStatus('finished');
        } else {
          serve(game, playerScored ? -1 : 1);
        }
      }
    }

    function animate(time: number) {
      const delta = previousTime ? (time - previousTime) / 1000 : 0;
      previousTime = time;
      update(delta);
      draw();
      frameId = window.requestAnimationFrame(animate);
    }

    function onKeyDown(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      if (key === 'arrowup' || key === 'arrowdown' || key === ' ' || key === 'escape') {
        event.preventDefault();
      }
      if (key === 'arrowup' || key === 'w') keysRef.current.up = true;
      if (key === 'arrowdown' || key === 's') keysRef.current.down = true;
      if (key === 'escape' && game.status === 'playing') {
        game.status = 'paused';
        setStatus('paused');
      }
    }

    function onKeyUp(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      if (key === 'arrowup' || key === 'w') keysRef.current.up = false;
      if (key === 'arrowdown' || key === 's') keysRef.current.down = false;
    }

    function onPointerMove(event: PointerEvent) {
      if (game.status !== 'playing') return;
      const bounds = activeCanvas.getBoundingClientRect();
      game.playerY = ((event.clientY - bounds.top) / bounds.height) * HEIGHT;
      game.playerY = Math.max(PADDLE_HEIGHT / 2, Math.min(HEIGHT - PADDLE_HEIGHT / 2, game.playerY));
    }

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    activeCanvas.addEventListener('pointermove', onPointerMove);
    frameId = window.requestAnimationFrame(animate);

    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      activeCanvas.removeEventListener('pointermove', onPointerMove);
    };
  }, []);

  function startGame() {
    const game = gameRef.current;
    const resuming = game.status === 'paused';
    if (game.status === 'finished') {
      Object.assign(game, createGame());
      setScore({ player: 0, cpu: 0 });
    }
    game.status = 'playing';
    if (!resuming) serve(game, 1);
    setStatus('playing');
  }

  function togglePause() {
    const game = gameRef.current;
    if (game.status === 'playing') {
      game.status = 'paused';
      setStatus('paused');
    } else if (game.status === 'paused') {
      game.status = 'playing';
      setStatus('playing');
    }
  }

  function resetGame() {
    gameRef.current = createGame();
    keysRef.current = { up: false, down: false };
    setScore({ player: 0, cpu: 0 });
    setStatus('ready');
  }

  const overlayTitle =
    status === 'paused' ? 'Take a breather' : status === 'finished' ? (score.player > score.cpu ? 'You win!' : 'CPU wins') : 'Ready to rally?';
  const overlayText =
    status === 'paused'
      ? 'The court is yours whenever you’re ready.'
      : status === 'finished'
        ? `Final score ${score.player} — ${score.cpu}`
        : 'First to five takes the match.';

  return (
    <main className="pong-page">
      <header className="pong-header">
        <a className="pong-brand" href="/" aria-label="Pong home">
          <span className="pong-brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span>OFFLINE CLUB</span>
        </a>
        <div className="pong-round">
          <span className="live-dot" />
          LOCAL MATCH
        </div>
      </header>

      <section className="pong-content" aria-label="Pong game">
        <div className="pong-intro">
          <p className="pong-eyebrow">THE CLASSIC, REIMAGINED</p>
          <h1>Rally <span>point.</span></h1>
          <p className="pong-subtitle">A little friendly competition. Just you and the machine.</p>
        </div>

        <div className="pong-scoreboard" aria-live="polite">
          <div className="score-player">
            <span className="score-dot" />
            <span className="score-label">PLAYER</span>
            <strong>{score.player.toString().padStart(2, '0')}</strong>
          </div>
          <span className="score-divider">:</span>
          <div className="score-cpu">
            <strong>{score.cpu.toString().padStart(2, '0')}</strong>
            <span className="score-label">CPU</span>
            <span className="score-dot" />
          </div>
        </div>

        <div className="pong-court">
          <canvas
            ref={canvasRef}
            className="pong-canvas"
            width={WIDTH}
            height={HEIGHT}
            aria-label={`Pong court. Player ${score.player}, CPU ${score.cpu}. Use W and S or the arrow keys to move.`}
          />
          {status !== 'playing' && (
            <div className="pong-overlay">
              <span className="overlay-kicker">{status === 'finished' ? 'MATCH COMPLETE' : status === 'paused' ? 'PAUSED' : 'PONG / 001'}</span>
              <h2>{overlayTitle}</h2>
              <p>{overlayText}</p>
              <button className="play-button" onClick={startGame}>
                <span aria-hidden="true">{status === 'paused' ? '▶' : status === 'finished' ? '↺' : '▶'}</span>
                {status === 'paused' ? 'RESUME MATCH' : status === 'finished' ? 'PLAY AGAIN' : 'START MATCH'}
              </button>
            </div>
          )}
          {status === 'playing' && (
            <span className="court-live" aria-label="Match in progress">
              <span className="live-dot" />
              IN PLAY
            </span>
          )}
        </div>

        <div className="pong-controls">
          <p className="controls-hint">
            <span className="key-pair"><kbd>W</kbd><kbd>S</kbd></span>
            <span className="hint-or">OR</span>
            <span className="key-pair"><kbd>↑</kbd><kbd>↓</kbd></span>
            <span className="hint-description">TO MOVE</span>
            <span className="hint-separator">·</span>
            <span className="mouse-icon" aria-hidden="true">⌖</span>
            <span className="hint-description">MOUSE OR TOUCH</span>
          </p>
          <div className="control-actions">
            {status === 'playing' && (
              <button className="text-button" onClick={togglePause}>PAUSE <kbd>ESC</kbd></button>
            )}
            <button className="text-button reset-button" onClick={resetGame}>↺ <span>RESET</span></button>
          </div>
        </div>
      </section>

      <footer className="pong-footer">
        <span>BUILT FOR THE LOVE OF THE GAME</span>
        <span>BEST OF FIVE <i>✳</i></span>
      </footer>
    </main>
  );
}
