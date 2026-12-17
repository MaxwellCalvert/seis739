export type ChessSide = 'w' | 'b';
export type ChessPiece =
	| 'K'
	| 'Q'
	| 'R'
	| 'B'
	| 'N'
	| 'P'
	| 'k'
	| 'q'
	| 'r'
	| 'b'
	| 'n'
	| 'p';

export interface ChessPosition {
	board: Array<ChessPiece | null>;
	turn: ChessSide;
	castling: string;
	enPassant: number | null;
	halfmove: number;
	fullmove: number;
}

export interface ChessMove {
	from: number;
	to: number;
	promotion?: ChessPiece;
}

export type ChessStatus = 'active' | 'checkmate' | 'stalemate';

export interface ChessGameResult {
	position: ChessPosition;
	status: ChessStatus;
	checkmateSide: ChessSide | null;
}

const BACK_RANK = { w: 0, b: 7 };
const START_RANK = { w: 6, b: 1 };
const PAWN_DIRECTION = { w: -1, b: 1 };
const PROMOTION_PIECES = ['q', 'r', 'b', 'n'] as const;

export const INITIAL_CHESS_FEN =
	'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function pieceSide(piece: ChessPiece): ChessSide {
	return piece === piece.toUpperCase() ? 'w' : 'b';
}

function pieceType(piece: ChessPiece): string {
	return piece.toLowerCase();
}

function sidePiece(pieceTypeName: string, side: ChessSide): ChessPiece {
	const piece = pieceTypeName.toUpperCase();
	return (side === 'w' ? piece : piece.toLowerCase()) as ChessPiece;
}

function opponent(side: ChessSide): ChessSide {
	return side === 'w' ? 'b' : 'w';
}

function coordinates(square: number): [number, number] {
	return [Math.floor(square / 8), square % 8];
}

function squareFromCoordinates(row: number, column: number): number {
	return row * 8 + column;
}

export function parseSquare(value: string): number | null {
	if (!/^[a-h][1-8]$/.test(value)) {
		return null;
	}

	const column = value.charCodeAt(0) - 97;
	const row = 8 - Number(value[1]);
	return squareFromCoordinates(row, column);
}

export function squareName(square: number): string {
	const [row, column] = coordinates(square);
	return `${String.fromCharCode(97 + column)}${8 - row}`;
}

export function parseFen(fen: string): ChessPosition {
	const fields = fen.trim().split(/\s+/);

	if (fields.length !== 6) {
		throw new Error('Invalid FEN field count');
	}

	const [boardField, turn, castling, enPassant, halfmove, fullmove] =
		fields;
	const ranks = boardField.split('/');

	if (
		ranks.length !== 8 ||
		(turn !== 'w' && turn !== 'b') ||
		!/^[KQkq-]+$/.test(castling) ||
		!/^(-|[a-h][36])$/.test(enPassant) ||
		!/^\d+$/.test(halfmove) ||
		!/^[1-9]\d*$/.test(fullmove)
	) {
		throw new Error('Invalid FEN fields');
	}

	const board: Array<ChessPiece | null> = [];

	for (const rank of ranks) {
		let column = 0;

		for (const character of rank) {
			if (/^[1-8]$/.test(character)) {
				const emptySquares = Number(character);
				for (let index = 0; index < emptySquares; index += 1) {
					board.push(null);
					column += 1;
				}
			} else if (/^[KQRBNPkqrbnp]$/.test(character)) {
				board.push(character as ChessPiece);
				column += 1;
			} else {
				throw new Error('Invalid FEN piece');
			}
		}

		if (column !== 8) {
			throw new Error('Invalid FEN rank width');
		}
	}

	if (board.length !== 64) {
		throw new Error('Invalid FEN board');
	}

	return {
		board,
		turn,
		castling: castling === '-' ? '' : castling,
		enPassant: enPassant === '-' ? null : parseSquare(enPassant),
		halfmove: Number(halfmove),
		fullmove: Number(fullmove),
	};
}

export function serializeFen(position: ChessPosition): string {
	const ranks: string[] = [];

	for (let row = 0; row < 8; row += 1) {
		let rank = '';
		let emptyCount = 0;

		for (let column = 0; column < 8; column += 1) {
			const piece = position.board[squareFromCoordinates(row, column)];

			if (piece) {
				if (emptyCount > 0) {
					rank += emptyCount;
					emptyCount = 0;
				}
				rank += piece;
			} else {
				emptyCount += 1;
			}
		}

		if (emptyCount > 0) {
			rank += emptyCount;
		}

		ranks.push(rank);
	}

	return [
		ranks.join('/'),
		position.turn,
		position.castling || '-',
		position.enPassant === null ? '-' : squareName(position.enPassant),
		position.halfmove,
		position.fullmove,
	].join(' ');
}

function isSquareAttacked(
	position: ChessPosition,
	target: number,
	attacker: ChessSide,
): boolean {
	const [targetRow, targetColumn] = coordinates(target);

	const pawnRow =
		targetRow + (attacker === 'w' ? 1 : -1);
	const pawnPiece = sidePiece('p', attacker);

	for (const columnOffset of [-1, 1]) {
		const pawnColumn = targetColumn + columnOffset;
		if (
			pawnRow >= 0 &&
			pawnRow < 8 &&
			pawnColumn >= 0 &&
			pawnColumn < 8 &&
			position.board[squareFromCoordinates(pawnRow, pawnColumn)] ===
				pawnPiece
		) {
			return true;
		}
	}

	const knightPiece = sidePiece('n', attacker);
	for (const [rowOffset, columnOffset] of [
		[-2, -1],
		[-2, 1],
		[-1, -2],
		[-1, 2],
		[1, -2],
		[1, 2],
		[2, -1],
		[2, 1],
	]) {
		const row = targetRow + rowOffset;
		const column = targetColumn + columnOffset;

		if (
			row >= 0 &&
			row < 8 &&
			column >= 0 &&
			column < 8 &&
			position.board[squareFromCoordinates(row, column)] === knightPiece
		) {
			return true;
		}
	}

	const kingPiece = sidePiece('k', attacker);
	for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) {
		for (let columnOffset = -1; columnOffset <= 1; columnOffset += 1) {
			if (rowOffset === 0 && columnOffset === 0) {
				continue;
			}

			const row = targetRow + rowOffset;
			const column = targetColumn + columnOffset;

			if (
				row >= 0 &&
				row < 8 &&
				column >= 0 &&
				column < 8 &&
				position.board[squareFromCoordinates(row, column)] === kingPiece
			) {
				return true;
			}
		}
	}

	const directions = [
		[-1, 0, ['r', 'q']],
		[1, 0, ['r', 'q']],
		[0, -1, ['r', 'q']],
		[0, 1, ['r', 'q']],
		[-1, -1, ['b', 'q']],
		[-1, 1, ['b', 'q']],
		[1, -1, ['b', 'q']],
		[1, 1, ['b', 'q']],
	] as const;

	for (const [rowOffset, columnOffset, types] of directions) {
		let row = targetRow + rowOffset;
		let column = targetColumn + columnOffset;

		while (row >= 0 && row < 8 && column >= 0 && column < 8) {
			const piece =
				position.board[squareFromCoordinates(row, column)];

			if (piece) {
				if (
					pieceSide(piece) === attacker &&
					types.some((type) => type === pieceType(piece))
				) {
					return true;
				}
				break;
			}

			row += rowOffset;
			column += columnOffset;
		}
	}

	return false;
}

function isInCheck(position: ChessPosition, side: ChessSide): boolean {
	const kingPiece = sidePiece('k', side);
	const kingSquare = position.board.indexOf(kingPiece);

	if (kingSquare < 0) {
		return true;
	}

	return isSquareAttacked(position, kingSquare, opponent(side));
}

function addStandardMove(
	moves: ChessMove[],
	position: ChessPosition,
	from: number,
	to: number,
	side: ChessSide,
) {
	const target = position.board[to];

	if (!target) {
		moves.push({ from, to });
		return;
	}

	if (pieceSide(target) !== side && pieceType(target) !== 'k') {
		moves.push({ from, to });
	}
}

function getPseudoMoves(position: ChessPosition): ChessMove[] {
	const moves: ChessMove[] = [];
	const side = position.turn;

	for (let from = 0; from < 64; from += 1) {
		const piece = position.board[from];

		if (!piece || pieceSide(piece) !== side) {
			continue;
		}

		const [row, column] = coordinates(from);
		const type = pieceType(piece);

		if (type === 'p') {
			const direction = PAWN_DIRECTION[side];
			const oneRow = row + direction;
			const oneSquare =
				oneRow >= 0 && oneRow < 8
					? squareFromCoordinates(oneRow, column)
					: -1;

			if (oneSquare >= 0 && !position.board[oneSquare]) {
				if (oneRow === BACK_RANK[side]) {
					for (const promotion of PROMOTION_PIECES) {
						moves.push({
							from,
							to: oneSquare,
							promotion: sidePiece(promotion, side),
						});
					}
				} else {
					moves.push({ from, to: oneSquare });
				}

				if (row === START_RANK[side]) {
					const twoRow = row + direction * 2;
					const twoSquare = squareFromCoordinates(twoRow, column);

					if (!position.board[twoSquare]) {
						moves.push({ from, to: twoSquare });
					}
				}
			}

			for (const columnOffset of [-1, 1]) {
				const targetColumn = column + columnOffset;

				if (
					oneRow < 0 ||
					oneRow >= 8 ||
					targetColumn < 0 ||
					targetColumn >= 8
				) {
					continue;
				}

				const target = squareFromCoordinates(oneRow, targetColumn);
				const targetPiece = position.board[target];

				if (
					targetPiece &&
					pieceSide(targetPiece) !== side &&
					pieceType(targetPiece) !== 'k'
				) {
					if (oneRow === BACK_RANK[side]) {
						for (const promotion of PROMOTION_PIECES) {
							moves.push({
								from,
								to: target,
								promotion: sidePiece(promotion, side),
							});
						}
					} else {
						moves.push({ from, to: target });
					}
				} else if (
					target === position.enPassant &&
					!targetPiece
				) {
					const capturedPawnSquare =
						target + (side === 'w' ? 8 : -8);
					const capturedPawn =
						position.board[capturedPawnSquare];

					if (
						capturedPawn &&
						pieceType(capturedPawn) === 'p' &&
						pieceSide(capturedPawn) !== side
					) {
						moves.push({ from, to: target });
					}
				}
			}
		} else if (type === 'n') {
			for (const [rowOffset, columnOffset] of [
				[-2, -1],
				[-2, 1],
				[-1, -2],
				[-1, 2],
				[1, -2],
				[1, 2],
				[2, -1],
				[2, 1],
			]) {
				const targetRow = row + rowOffset;
				const targetColumn = column + columnOffset;

				if (
					targetRow >= 0 &&
					targetRow < 8 &&
					targetColumn >= 0 &&
					targetColumn < 8
				) {
					addStandardMove(
						moves,
						position,
						from,
						squareFromCoordinates(targetRow, targetColumn),
						side,
					);
				}
			}
		} else if (type === 'b' || type === 'r' || type === 'q') {
			const directions =
				type === 'b'
					? [
						[-1, -1],
						[-1, 1],
						[1, -1],
						[1, 1],
					]
					: type === 'r'
						? [
							[-1, 0],
							[1, 0],
							[0, -1],
							[0, 1],
						]
						: [
							[-1, 0],
							[1, 0],
							[0, -1],
							[0, 1],
							[-1, -1],
							[-1, 1],
							[1, -1],
							[1, 1],
						];

			for (const [rowOffset, columnOffset] of directions) {
				let targetRow = row + rowOffset;
				let targetColumn = column + columnOffset;

				while (
					targetRow >= 0 &&
					targetRow < 8 &&
					targetColumn >= 0 &&
					targetColumn < 8
				) {
					const target = squareFromCoordinates(
						targetRow,
						targetColumn,
					);
					const targetPiece = position.board[target];

					if (!targetPiece) {
						moves.push({ from, to: target });
					} else {
						if (
							pieceSide(targetPiece) !== side &&
							pieceType(targetPiece) !== 'k'
						) {
							moves.push({ from, to: target });
						}
						break;
					}

					targetRow += rowOffset;
					targetColumn += columnOffset;
				}
			}
		} else if (type === 'k') {
			for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) {
				for (
					let columnOffset = -1;
					columnOffset <= 1;
					columnOffset += 1
				) {
					if (rowOffset === 0 && columnOffset === 0) {
						continue;
					}

					const targetRow = row + rowOffset;
					const targetColumn = column + columnOffset;

					if (
						targetRow >= 0 &&
						targetRow < 8 &&
						targetColumn >= 0 &&
						targetColumn < 8
					) {
						addStandardMove(
							moves,
							position,
							from,
							squareFromCoordinates(targetRow, targetColumn),
							side,
						);
					}
				}
			}

			const kingStart = side === 'w' ? 60 : 4;
			const kingRook = side === 'w' ? 63 : 7;
			const queenRook = side === 'w' ? 56 : 0;
			const kingRights = side === 'w' ? 'K' : 'k';
			const queenRights = side === 'w' ? 'Q' : 'q';
			const enemy = opponent(side);

			if (
				from === kingStart &&
				position.castling.includes(kingRights) &&
				position.board[kingRook] === sidePiece('r', side) &&
				!position.board[kingStart + 1] &&
				!position.board[kingStart + 2] &&
				!isSquareAttacked(position, kingStart, enemy) &&
				!isSquareAttacked(position, kingStart + 1, enemy) &&
				!isSquareAttacked(position, kingStart + 2, enemy)
			) {
				moves.push({ from, to: kingStart + 2 });
			}

			if (
				from === kingStart &&
				position.castling.includes(queenRights) &&
				position.board[queenRook] === sidePiece('r', side) &&
				!position.board[kingStart - 1] &&
				!position.board[kingStart - 2] &&
				!position.board[kingStart - 3] &&
				!isSquareAttacked(position, kingStart, enemy) &&
				!isSquareAttacked(position, kingStart - 1, enemy) &&
				!isSquareAttacked(position, kingStart - 2, enemy)
			) {
				moves.push({ from, to: kingStart - 2 });
			}
		}
	}

	return moves;
}

function applyMove(position: ChessPosition, move: ChessMove): ChessPosition {
	const board = [...position.board];
	const piece = board[move.from];

	if (!piece) {
		throw new Error('Cannot move an empty square');
	}

	const side = pieceSide(piece);
	const type = pieceType(piece);
	const capturedPiece = board[move.to];
	const isEnPassant =
		type === 'p' &&
		move.to === position.enPassant &&
		!capturedPiece;

	board[move.from] = null;

	if (isEnPassant) {
		board[move.to + (side === 'w' ? 8 : -8)] = null;
	}

	if (type === 'k' && Math.abs(move.to - move.from) === 2) {
		const kingside = move.to > move.from;
		const rookFrom = kingside ? move.from + 3 : move.from - 4;
		const rookTo = kingside ? move.from + 1 : move.from - 1;
		board[rookTo] = board[rookFrom];
		board[rookFrom] = null;
	}

	board[move.to] =
		type === 'p' && move.promotion
			? move.promotion
			: piece;

	let castling = position.castling;

	if (type === 'k') {
		castling = castling.replace(side === 'w' ? /K|Q/g : /k|q/g, '');
	}

	const rookRights: Record<number, string> = {
		56: 'Q',
		63: 'K',
		0: 'q',
		7: 'k',
	};

	if (type === 'r' && rookRights[move.from]) {
		castling = castling.replace(rookRights[move.from], '');
	}

	if (capturedPiece && pieceType(capturedPiece) === 'r') {
		const right = rookRights[move.to];
		if (right) {
			castling = castling.replace(right, '');
		}
	}

	const enPassant =
		type === 'p' && Math.abs(move.to - move.from) === 16
			? (move.from + move.to) / 2
			: null;
	const isCapture = Boolean(capturedPiece) || isEnPassant;

	return {
		board,
		turn: opponent(position.turn),
		castling,
		enPassant,
		halfmove: type === 'p' || isCapture ? 0 : position.halfmove + 1,
		fullmove:
			position.turn === 'b' ? position.fullmove + 1 : position.fullmove,
	};
}

export function getLegalMoves(position: ChessPosition): ChessMove[] {
	const side = position.turn;

	return getPseudoMoves(position).filter((move) => {
		const nextPosition = applyMove(position, move);
		return !isInCheck(nextPosition, side);
	});
}

export function makeLegalMove(
	position: ChessPosition,
	move: ChessMove,
): ChessGameResult | null {
	const legalMove = getLegalMoves(position).find(
		(candidate) =>
			candidate.from === move.from &&
			candidate.to === move.to &&
			(!move.promotion || candidate.promotion === move.promotion),
	);

	if (!legalMove) {
		return null;
	}

	const nextPosition = applyMove(position, legalMove);
	const legalReplies = getLegalMoves(nextPosition);
	const inCheck = isInCheck(nextPosition, nextPosition.turn);

	let status: ChessStatus = 'active';
	let checkmateSide: ChessSide | null = null;

	if (legalReplies.length === 0) {
		status = inCheck ? 'checkmate' : 'stalemate';
		checkmateSide = inCheck ? nextPosition.turn : null;
	}

	return {
		position: nextPosition,
		status,
		checkmateSide,
	};
}
