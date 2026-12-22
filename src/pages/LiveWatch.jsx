import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import api from '../services/api';
import { AuthService } from '../services/AuthService';
import { socketClient } from '../services/SocketService';
import '../index.css';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const getLivePairing = async (tournamentId, pairingId) => {
    const response = await api.get(`/api/tournaments/${tournamentId}/pairings/${pairingId}/live`);
    return response.data;
};

const formatClock = (seconds) => {
    if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) return null;
    const clamped = Math.max(0, Math.floor(Number(seconds)));
    const m = Math.floor(clamped / 60);
    const s = clamped % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

const normalizeMoves = (rawMoves, rawHistory) => {
    if (Array.isArray(rawMoves) && rawMoves.length > 0) {
        return rawMoves.map((m, idx) => {
            if (typeof m === 'string') {
                return { moveNumber: Math.floor(idx / 2) + 1, sanMove: m, evaluation: null };
            }
            return {
                moveNumber: m.moveNumber ?? Math.floor(idx / 2) + 1,
                sanMove: m.sanMove ?? m.san ?? m.move ?? '',
                evaluation: m.evaluation ?? null,
            };
        });
    }
    if (Array.isArray(rawHistory) && rawHistory.length > 0) {
        return rawHistory.map((m, idx) => ({
            moveNumber: Math.floor(idx / 2) + 1,
            sanMove: m,
            evaluation: null,
        }));
    }
    return [];
};

const buildFenAtMove = (moveList, targetIdx) => {
    if (!window.Chess || targetIdx < 0) return START_FEN;
    const chess = new window.Chess();
    for (let i = 0; i <= targetIdx && i < moveList.length; i++) {
        const raw = moveList[i].sanMove;
        if (!raw) break;
        const trimmed = String(raw).trim();
        let moved = chess.move(trimmed.replace(/0-0-0/g, 'O-O-O').replace(/0-0/g, 'O-O'));
        if (!moved && /^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(trimmed)) {
            const lower = trimmed.toLowerCase();
            moved = chess.move({
                from: lower.slice(0, 2),
                to: lower.slice(2, 4),
                promotion: lower.length === 5 ? lower[4] : undefined,
            });
        }
        if (!moved) break;
    }
    return chess.fen();
};

export default function LiveWatch() {
    const navigate = useNavigate();
    const { tournamentId, pairingId } = useParams();

    const [username, setUsername] = useState('Người chơi');
    const [liveState, setLiveState] = useState(null);
    const [moves, setMoves] = useState([]);
    const [fen, setFen] = useState(START_FEN);
    const [viewIndex, setViewIndex] = useState(-1); // -1 means start; >=0 is specific move
    const [followLive, setFollowLive] = useState(true);
    const [orientation, setOrientation] = useState('white');
    const [errorMsg, setErrorMsg] = useState('');
    const [loading, setLoading] = useState(true);
    const [displayWhiteTime, setDisplayWhiteTime] = useState(null);
    const [displayBlackTime, setDisplayBlackTime] = useState(null);

    const boardRef = useRef(null);
    const followLiveRef = useRef(true);
    const movesRef = useRef([]);

    useEffect(() => {
        followLiveRef.current = followLive;
    }, [followLive]);

    useEffect(() => {
        movesRef.current = moves;
    }, [moves]);

    const applySnapshot = useCallback((data) => {
        if (!data) return;
        setLiveState(prev => ({ ...(prev || {}), ...data }));
        const normalized = normalizeMoves(data.moves, data.history);
        setMoves(normalized);
        if (followLiveRef.current) {
            setFen(data.fen || START_FEN);
            setViewIndex(normalized.length - 1);
        }
        if (data.timeWhite !== undefined) setDisplayWhiteTime(Number(data.timeWhite));
        if (data.timeBlack !== undefined) setDisplayBlackTime(Number(data.timeBlack));
    }, []);

    // Initialize auth & initial REST fetch
    useEffect(() => {
        let active = true;
        const init = async () => {
            const token = await AuthService.getValidToken();
            if (!active) return;
            if (!token) {
                navigate('/login');
                return;
            }
            const payload = AuthService.parseToken(token);
            if (payload?.username) {
                setUsername(payload.username);
            }

            try {
                const data = await getLivePairing(tournamentId, pairingId);
                if (!active) return;
                applySnapshot(data);
            } catch (err) {
                if (!active) return;
                console.error('Failed to load live pairing:', err);
                const statusInfo = err.response?.status ? ` (HTTP ${err.response.status})` : '';
                const detail = err.response?.data?.message || err.message || 'Không thể tải trạng thái trực tiếp của trận đấu.';
                setErrorMsg(`${detail}${statusInfo}`);
            } finally {
                if (active) setLoading(false);
            }
        };
        init();
        return () => { active = false; };
    }, [tournamentId, pairingId, navigate, applySnapshot]);

    // Subscribe to WebSocket spectator room
    useEffect(() => {
        const numericPairingId = Number(pairingId);
        if (!numericPairingId) return;

        const handleMessage = (raw) => {
            try {
                const msg = JSON.parse(raw);
                if (Number(msg.pairingId) !== numericPairingId) return;

                if (msg.type === 'SPECTATOR_MOVE') {
                    const normalized = normalizeMoves(msg.moves, msg.history);
                    setLiveState(prev => ({
                        ...(prev || {}),
                        status: 'LIVE',
                        source: msg.source || prev?.source,
                        fen: msg.fen || prev?.fen,
                        lastMove: msg.move || msg.lastMove || prev?.lastMove,
                        lastMoveTime: msg.lastMoveTime ?? Date.now(),
                        evaluation: msg.evaluation !== undefined ? msg.evaluation : prev?.evaluation,
                        whiteLabel: msg.whiteLabel ?? prev?.whiteLabel,
                        blackLabel: msg.blackLabel ?? prev?.blackLabel,
                        timeWhite: msg.timeWhite !== undefined ? msg.timeWhite : prev?.timeWhite,
                        timeBlack: msg.timeBlack !== undefined ? msg.timeBlack : prev?.timeBlack,
                    }));
                    setMoves(normalized);
                    if (msg.timeWhite !== undefined) setDisplayWhiteTime(Number(msg.timeWhite));
                    if (msg.timeBlack !== undefined) setDisplayBlackTime(Number(msg.timeBlack));
                    if (followLiveRef.current) {
                        if (msg.fen) setFen(msg.fen);
                        setViewIndex(normalized.length - 1);
                    }
                } else if (msg.type === 'SPECTATOR_GAME_OVER') {
                    setLiveState(prev => ({
                        ...(prev || {}),
                        status: 'FINISHED',
                        result: msg.result || prev?.result,
                        reason: msg.reason || prev?.reason,
                        gameId: msg.gameId ?? prev?.gameId,
                    }));
                }
            } catch {
                // Ignore unrelated WS messages
            }
        };

        socketClient.connect();
        socketClient.addListener(handleMessage);
        socketClient.send({ type: 'SPECTATE_JOIN', pairingId: numericPairingId });

        return () => {
            socketClient.send({ type: 'SPECTATE_LEAVE', pairingId: numericPairingId });
            socketClient.removeListener(handleMessage);
        };
    }, [pairingId]);

    // Light fallback polling while match is not finished
    useEffect(() => {
        if (!liveState || liveState.status === 'FINISHED') return;
        const interval = setInterval(async () => {
            try {
                const data = await getLivePairing(tournamentId, pairingId);
                applySnapshot(data);
            } catch {
                // Ignore transient polling errors
            }
        }, 3000);
        return () => clearInterval(interval);
    }, [tournamentId, pairingId, liveState?.status, applySnapshot]);

    // Live countdown clocks for WebSocket matches
    useEffect(() => {
        if (!liveState || liveState.status !== 'LIVE' || liveState.source !== 'ws') return;
        const isWhiteTurn = (liveState.fen || START_FEN).includes(' w ');
        const interval = setInterval(() => {
            if (!liveState.lastMoveTime) return;
            const elapsed = Math.floor((Date.now() - Number(liveState.lastMoveTime)) / 1000);
            if (isWhiteTurn && liveState.timeWhite !== undefined) {
                setDisplayWhiteTime(Math.max(0, Number(liveState.timeWhite) - elapsed));
            } else if (!isWhiteTurn && liveState.timeBlack !== undefined) {
                setDisplayBlackTime(Math.max(0, Number(liveState.timeBlack) - elapsed));
            }
        }, 500);
        return () => clearInterval(interval);
    }, [liveState]);

    // Initialize / update Chessboard instance
    useEffect(() => {
        if (loading || errorMsg || !window.Chessboard) return;
        const boardEl = document.getElementById('live-watch-board');
        if (!boardEl) return;

        if (!boardRef.current) {
            boardRef.current = window.Chessboard('live-watch-board', {
                position: fen,
                orientation,
                draggable: false,
                pieceTheme: '/chessPieces/{piece}.png',
            });
        } else {
            boardRef.current.orientation(orientation);
            boardRef.current.position(fen, true);
        }
    }, [loading, errorMsg, fen, orientation]);

    useEffect(() => {
        return () => {
            if (boardRef.current) {
                try {
                    boardRef.current.destroy();
                } catch {
                    // ignore cleanup error
                }
                boardRef.current = null;
            }
        };
    }, []);

    const handleJumpToMove = (idx) => {
        const list = movesRef.current;
        if (idx < -1 || idx >= list.length) return;
        setFollowLive(idx === list.length - 1);
        setViewIndex(idx);
        setFen(buildFenAtMove(list, idx));
    };

    const handleSnapToLive = () => {
        setFollowLive(true);
        setViewIndex(moves.length - 1);
        setFen(liveState?.fen || START_FEN);
    };

    const activeEval = (() => {
        if (viewIndex >= 0 && moves[viewIndex]?.evaluation !== null && moves[viewIndex]?.evaluation !== undefined) {
            return Number(moves[viewIndex].evaluation);
        }
        if (followLive && liveState?.evaluation !== null && liveState?.evaluation !== undefined) {
            return Number(liveState.evaluation);
        }
        return null;
    })();

    const evalPercentage = activeEval === null || Number.isNaN(activeEval)
        ? 50
        : Math.max(5, Math.min(95, 50 + activeEval * 8));

    const evalText = activeEval === null || Number.isNaN(activeEval)
        ? '-'
        : (activeEval > 0 ? `+${activeEval.toFixed(1)}` : activeEval.toFixed(1));

    const topPlayer = orientation === 'white'
        ? {
            name: liveState?.blackPlayerName || 'Quân Đen',
            rating: liveState?.blackPlayerRating,
            label: liveState?.blackLabel,
            colorIcon: '⚫',
            colorText: 'ĐEN',
            time: displayBlackTime,
        }
        : {
            name: liveState?.whitePlayerName || 'Quân Trắng',
            rating: liveState?.whitePlayerRating,
            label: liveState?.whiteLabel,
            colorIcon: '⚪',
            colorText: 'TRẮNG',
            time: displayWhiteTime,
        };

    const bottomPlayer = orientation === 'white'
        ? {
            name: liveState?.whitePlayerName || 'Quân Trắng',
            rating: liveState?.whitePlayerRating,
            label: liveState?.whiteLabel,
            colorIcon: '⚪',
            colorText: 'TRẮNG',
            time: displayWhiteTime,
        }
        : {
            name: liveState?.blackPlayerName || 'Quân Đen',
            rating: liveState?.blackPlayerRating,
            label: liveState?.blackLabel,
            colorIcon: '⚫',
            colorText: 'ĐEN',
            time: displayBlackTime,
        };

    const renderPlayerBar = (player, marginStyle) => (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', ...marginStyle, padding: '0 4px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                <div className="avatar-small" style={{ width: '32px', height: '32px', fontSize: '0.9rem', background: '#302e2c', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <span style={{ fontSize: '1.1rem' }}>{player.label ? '🤖' : '👤'}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: '700', fontSize: '1rem', color: '#e3e3e3', fontFamily: '"Outfit", sans-serif' }}>
                        {player.name}
                    </span>
                    {player.rating && (
                        <span style={{ fontSize: '0.8rem', color: '#9ca3af' }}>({player.rating})</span>
                    )}
                    {player.label && (
                        <span style={{ fontSize: '0.72rem', color: '#60a5fa', background: 'rgba(59,130,246,0.12)', border: '1px solid rgba(59,130,246,0.25)', padding: '2px 7px', borderRadius: '4px', fontWeight: '600' }}>
                            {player.label}
                        </span>
                    )}
                </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {player.time !== null && (
                    <div style={{ background: '#1c1a17', border: '1px solid #403d39', padding: '5px 10px', borderRadius: '4px', fontSize: '0.9rem', color: '#fff', fontWeight: '800', fontFamily: 'monospace' }}>
                        {formatClock(player.time)}
                    </div>
                )}
                <div style={{ background: '#262421', border: '1px solid rgba(255,255,255,0.06)', padding: '5px 10px', borderRadius: '4px', fontSize: '0.8rem', color: '#babfc3', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span>{player.colorIcon}</span>
                    <span>{player.colorText}</span>
                </div>
            </div>
        </div>
    );

    if (loading) {
        return (
            <div className="main-menu-wrapper" style={{ display: 'flex', background: '#1c1a17', minHeight: '100vh', width: '100vw', color: '#fff', overflow: 'hidden' }}>
                <Sidebar username={username} />
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#babfc3', fontSize: '1.05rem' }}>
                    ⏳ Đang kết nối trực tiếp trận đấu...
                </div>
            </div>
        );
    }

    if (errorMsg) {
        return (
            <div className="main-menu-wrapper" style={{ display: 'flex', background: '#1c1a17', minHeight: '100vh', width: '100vw', color: '#fff', overflow: 'hidden' }}>
                <Sidebar username={username} />
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <div style={{ background: '#262421', border: '1px solid #312e2b', padding: '36px', borderRadius: '8px', textAlign: 'center', maxWidth: '480px' }}>
                        <h2 style={{ color: '#ef4444', marginTop: 0 }}>⚠️ Không thể xem trực tiếp</h2>
                        <p style={{ color: '#babfc3', marginBottom: '20px' }}>{errorMsg}</p>
                        <button
                            onClick={() => navigate(`/tournaments/detail/${tournamentId}`)}
                            style={{ background: '#81b64c', color: 'white', border: 'none', padding: '10px 20px', borderRadius: '6px', cursor: 'pointer', fontWeight: 'bold' }}
                        >
                            ← Quay lại Giải đấu
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const status = liveState?.status || 'WAITING';

    return (
        <div className="main-menu-wrapper" style={{ display: 'flex', background: '#1c1a17', minHeight: '100vh', width: '100vw', color: '#fff', overflow: 'hidden' }}>
            <Sidebar username={username} />

            {/* Board Area */}
            <div className="board-area" style={{ flex: 2, display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                <div className="board-container" style={{ position: 'relative', width: '100%', maxWidth: '85vh' }}>
                    {renderPlayerBar(topPlayer, { marginBottom: '8px' })}

                    <div style={{ display: 'flex', gap: '15px', alignItems: 'stretch' }}>
                        {activeEval !== null && (
                            <div className="eval-wrapper" style={{ height: 'auto', display: 'flex', flexDirection: 'column' }}>
                                <div className="eval-fill" style={{ height: `${evalPercentage}%` }}></div>
                                <div className="eval-text">{evalText}</div>
                            </div>
                        )}

                        <div
                            id="live-watch-board"
                            className="chess-board-wrapper"
                            style={{ flex: 1, aspectRatio: '1/1', boxShadow: '0 12px 40px rgba(0,0,0,0.65)', borderRadius: '6px', overflow: 'hidden', border: '1px solid #403d39' }}
                        ></div>
                    </div>

                    {renderPlayerBar(bottomPlayer, { marginTop: '8px' })}
                </div>
            </div>

            {/* Right Panel */}
            <div className="right-panel" style={{ display: 'flex', flexDirection: 'column', padding: '24px 12px', boxSizing: 'border-box', overflow: 'hidden', flex: '0 0 340px', width: '340px' }}>
                <div style={{ background: '#262421', border: '1px solid #312e2b', borderRadius: '8px', display: 'flex', flexDirection: 'column', height: '100%', padding: '20px', overflow: 'hidden', boxSizing: 'border-box', boxShadow: '0 8px 24px rgba(0,0,0,0.3)' }}>
                    {/* Header */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '15px', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: '12px' }}>
                        <div>
                            <h3 style={{ margin: 0, fontSize: '1.2rem', color: 'white', fontWeight: '800', fontFamily: '"Outfit", sans-serif' }}>
                                👁️ Xem Trực Tiếp
                            </h3>
                            <span style={{ color: '#babfc3', fontSize: '0.8rem', display: 'block', marginTop: '2px' }}>
                                Vòng {liveState?.roundNumber || '-'} • Giải đấu #{tournamentId}
                            </span>
                        </div>
                        <button
                            onClick={() => navigate(`/tournaments/detail/${tournamentId}`)}
                            style={{ padding: '6px 12px', fontSize: '0.8rem', color: '#babfc3', background: '#312e2b', border: '1px solid #403d39', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold' }}
                        >
                            ← Trở lại
                        </button>
                    </div>

                    {/* Status Banner */}
                    {status === 'LIVE' && (
                        <div style={{ background: 'rgba(239,68,68,0.12)', color: '#f87171', padding: '10px 14px', borderRadius: '6px', fontSize: '0.85rem', fontWeight: '800', textAlign: 'center', marginBottom: '12px', border: '1px solid rgba(239,68,68,0.28)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                            <span className="live-pulse"></span>
                            TRẬN ĐẤU ĐANG DIỄN RA
                        </div>
                    )}
                    {status === 'WAITING' && (
                        <div style={{ background: 'rgba(245,158,11,0.1)', color: '#fbbf24', padding: '10px 14px', borderRadius: '6px', fontSize: '0.85rem', fontWeight: '700', textAlign: 'center', marginBottom: '12px', border: '1px solid rgba(245,158,11,0.25)' }}>
                            ⏳ Đang chờ kỳ thủ vào bàn / nước đi đầu tiên
                        </div>
                    )}
                    {status === 'FINISHED' && (
                        <div style={{ background: 'rgba(129,182,76,0.12)', color: '#81b64c', padding: '10px 14px', borderRadius: '6px', fontSize: '0.85rem', fontWeight: '800', textAlign: 'center', marginBottom: '12px', border: '1px solid rgba(129,182,76,0.28)' }}>
                            🏁 Đã kết thúc • Kết quả: {liveState?.result || '*'}
                        </div>
                    )}

                    {/* Controls */}
                    <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
                        <button
                            onClick={() => setOrientation(o => (o === 'white' ? 'black' : 'white'))}
                            style={{ flex: 1, padding: '7px 10px', fontSize: '0.8rem', background: '#312e2b', border: '1px solid #403d39', color: '#e3e3e3', borderRadius: '4px', cursor: 'pointer', fontWeight: '600' }}
                        >
                            🔄 Lật bàn
                        </button>
                        {!followLive && (
                            <button
                                onClick={handleSnapToLive}
                                style={{ flex: 1, padding: '7px 10px', fontSize: '0.8rem', background: '#81b64c', border: 'none', color: '#fff', borderRadius: '4px', cursor: 'pointer', fontWeight: '700' }}
                            >
                                ⏭ Về trực tiếp
                            </button>
                        )}
                    </div>

                    {/* Move Sheet */}
                    <div style={{ flex: 1, overflowY: 'auto', background: '#1c1a17', borderRadius: '6px', border: '1px solid #312e2b', padding: '8px' }} className="custom-scrollbar">
                        {moves.length > 0 ? (
                            <div style={{ display: 'flex', flexDirection: 'column' }}>
                                {Array.from({ length: Math.ceil(moves.length / 2) }).map((_, idx) => {
                                    const wIdx = idx * 2;
                                    const bIdx = idx * 2 + 1;
                                    return (
                                        <div key={idx} style={{ display: 'grid', gridTemplateColumns: '40px 1fr 1fr', alignItems: 'center', padding: '6px 8px', borderBottom: '1px solid rgba(255,255,255,0.01)', background: idx % 2 === 0 ? 'rgba(255,255,255,0.01)' : 'transparent' }}>
                                            <span style={{ color: '#62605e', fontSize: '0.85rem', fontWeight: 'bold' }}>{idx + 1}.</span>
                                            <button
                                                onClick={() => handleJumpToMove(wIdx)}
                                                style={{ border: 'none', padding: '5px 8px', borderRadius: '4px', fontSize: '0.9rem', cursor: 'pointer', textAlign: 'left', fontWeight: '700', fontFamily: 'monospace', background: viewIndex === wIdx ? '#3d5e3a' : 'transparent', color: viewIndex === wIdx ? '#95d03a' : '#babfc3', width: 'fit-content' }}
                                            >
                                                {moves[wIdx].sanMove}
                                                {moves[wIdx].evaluation !== null && moves[wIdx].evaluation !== undefined && (
                                                    <span style={{ fontSize: '0.7rem', color: '#62605e', marginLeft: '4px' }}>
                                                        ({Number(moves[wIdx].evaluation) > 0 ? '+' : ''}{Number(moves[wIdx].evaluation).toFixed(1)})
                                                    </span>
                                                )}
                                            </button>
                                            {moves[bIdx] ? (
                                                <button
                                                    onClick={() => handleJumpToMove(bIdx)}
                                                    style={{ border: 'none', padding: '5px 8px', borderRadius: '4px', fontSize: '0.9rem', cursor: 'pointer', textAlign: 'left', fontWeight: '700', fontFamily: 'monospace', background: viewIndex === bIdx ? '#3d5e3a' : 'transparent', color: viewIndex === bIdx ? '#95d03a' : '#babfc3', width: 'fit-content' }}
                                                >
                                                    {moves[bIdx].sanMove}
                                                    {moves[bIdx].evaluation !== null && moves[bIdx].evaluation !== undefined && (
                                                        <span style={{ fontSize: '0.7rem', color: '#62605e', marginLeft: '4px' }}>
                                                            ({Number(moves[bIdx].evaluation) > 0 ? '+' : ''}{Number(moves[bIdx].evaluation).toFixed(1)})
                                                        </span>
                                                    )}
                                                </button>
                                            ) : <span />}
                                        </div>
                                    );
                                })}
                            </div>
                        ) : (
                            <div style={{ textAlign: 'center', padding: '30px', color: '#62605e', fontStyle: 'italic', fontSize: '0.85rem' }}>
                                Chưa có nước đi nào.
                            </div>
                        )}
                    </div>

                    {/* Step Navigation */}
                    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '20px', padding: '14px 0 0 0', borderTop: '1px solid rgba(255,255,255,0.05)', marginTop: '14px' }}>
                        <button onClick={() => handleJumpToMove(-1)} style={{ background: 'none', border: 'none', color: '#babfc3', fontSize: '1.35rem', cursor: 'pointer' }} title="Về đầu trận">⏮</button>
                        <button onClick={() => handleJumpToMove(Math.max(-1, viewIndex - 1))} style={{ background: 'none', border: 'none', color: '#babfc3', fontSize: '1.35rem', cursor: 'pointer' }} title="Lùi 1 nước">◀</button>
                        <button onClick={() => handleJumpToMove(Math.min(moves.length - 1, viewIndex + 1))} style={{ background: 'none', border: 'none', color: '#babfc3', fontSize: '1.35rem', cursor: 'pointer' }} title="Tiến 1 nước">▶</button>
                        <button onClick={handleSnapToLive} style={{ background: 'none', border: 'none', color: followLive ? '#81b64c' : '#babfc3', fontSize: '1.35rem', cursor: 'pointer' }} title="Đến nước mới nhất">⏭</button>
                    </div>

                    <div style={{ textAlign: 'center', marginTop: '8px', color: '#62605e', fontSize: '0.8rem' }}>
                        Nước đi: <strong>{Math.max(0, viewIndex + 1)}</strong> / {moves.length}
                        {followLive && status === 'LIVE' && <span style={{ color: '#81b64c', marginLeft: '8px', fontWeight: '700' }}>• LIVE</span>}
                    </div>

                    {status === 'FINISHED' && liveState?.gameId && liveState?.tournamentStatus === 'FINISHED' && (
                        <button
                            onClick={() => navigate(`/replay/${liveState.gameId}`)}
                            style={{ marginTop: '12px', width: '100%', background: '#81b64c', color: '#fff', border: 'none', padding: '10px', borderRadius: '6px', cursor: 'pointer', fontWeight: '700' }}
                        >
                            🎬 Xem Replay & Phân tích
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
