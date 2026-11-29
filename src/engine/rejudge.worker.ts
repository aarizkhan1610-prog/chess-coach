/// <reference lib="webworker" />
/*
 * Re-judging stored games, off the main thread.
 *
 * Judging is chess.js work — move lists, exchanges played out, the cause
 * detector — at around a quarter of a second a game. Done on the page, a
 * library of three hundred would freeze it for over a minute.
 */
import { rejudgeGame } from './analyze';
import type { AnalysedGame } from '../types';

self.onmessage = (e: MessageEvent<AnalysedGame>) => {
  self.postMessage(rejudgeGame(e.data));
};
