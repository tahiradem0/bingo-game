export declare const gameState: {
    activeGameId: string | null;
    waitingGameId: string | null;
    waitingStartTime: Date | null;
    lastDrawTime: number;
    finishingEndTime: number;
    pendingWinners: {
        userId: string;
        cardId: string;
        username: string;
    }[];
    isSpawningNewGame: boolean;
};
export declare const getEngineDebugState: () => {
    serverId: `${string}-${string}-${string}-${string}-${string}`;
    isEngineRunning: boolean;
    gameState: {
        activeGameId: string | null;
        waitingGameId: string | null;
        waitingStartTime: Date | null;
        lastDrawTime: number;
        finishingEndTime: number;
        pendingWinners: {
            userId: string;
            cardId: string;
            username: string;
        }[];
        isSpawningNewGame: boolean;
    };
    lastEmittedStartTime: string | null;
};
export declare function startEngine(): Promise<void>;
export declare function stopEngine(): void;
export declare function sendSyncToSocket(socket: any): void;
export declare function getSettings(): Promise<any>;
export declare function invalidateGameCache(): void;
export declare function registerBingoCall(gameId: string, userId: string, cardId: string, username: string): Promise<{
    success: boolean;
    reason?: string;
}>;
export declare function createNewGame(): Promise<void>;
//# sourceMappingURL=engine.d.ts.map