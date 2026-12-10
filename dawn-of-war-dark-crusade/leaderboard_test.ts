/**
 * Unit tests for the `dow1dc` leaderboard behavior.
 *
 * @module
 */
import { model } from "./leaderboard.ts";
import { registerLeaderboardTests } from "./leaderboard_cases.ts";

registerLeaderboardTests(model, "dow1dc");
