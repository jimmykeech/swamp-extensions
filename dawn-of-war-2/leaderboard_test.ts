/**
 * Unit tests for the `dow2` leaderboard behavior.
 *
 * @module
 */
import { model } from "./leaderboard.ts";
import { registerLeaderboardTests } from "./leaderboard_cases.ts";

registerLeaderboardTests(model, "dow2");
