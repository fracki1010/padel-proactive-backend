const express = require("express");
const controller = require("../controllers/tournament.controller");

const router = express.Router();

router.get("/", controller.listTournaments);
router.post("/", controller.createTournament);

// Declared BEFORE /:id so "blocked-courts" is not captured as a tournament id.
router.get("/blocked-courts", controller.getBlockedCourts);

router.post("/:id/activate", controller.activateTournament);
router.post("/:id/complete", controller.completeTournament);
router.post("/:id/cancel", controller.cancelTournament);

router.get("/:id/categories", controller.listCategories);
router.post("/:id/categories", controller.createCategory);
router.put("/:id/categories/:categoryId", controller.updateCategory);
router.delete("/:id/categories/:categoryId", controller.deleteCategory);

router.get("/:id/categories/:categoryId/teams", controller.listTeams);
router.post("/:id/categories/:categoryId/teams", controller.createTeam);
router.put("/:id/categories/:categoryId/teams/:teamId", controller.updateTeam);
router.delete("/:id/categories/:categoryId/teams/:teamId", controller.deleteTeam);

router.post("/:id/categories/:categoryId/bracket", controller.generateBracket);
router.get("/:id/categories/:categoryId/bracket", controller.getBracket);
router.delete("/:id/categories/:categoryId/bracket", controller.deleteBracket);
router.get("/:id/categories/:categoryId/ranking", controller.getRanking);

router.post("/:id/categories/:categoryId/matches/:matchId/result", controller.recordResult);
router.delete("/:id/categories/:categoryId/matches/:matchId/result", controller.clearResult);

// Edit an already-played result. The match knows its category, so this endpoint
// does not need the category segment.
router.put("/:id/matches/:matchId/result", controller.editResult);

router.put("/:id/categories/:categoryId/matches/:matchId/schedule", controller.scheduleMatch);

// Zone phase, playoff from zone results, and automatic schedule proposal.
router.post("/:id/categories/:categoryId/zones", controller.generateZones);
router.post("/:id/categories/:categoryId/zones/move", controller.moveZoneTeam);
router.get("/:id/categories/:categoryId/seeds/proposal", controller.getSeedProposal);
router.get("/:id/categories/:categoryId/format-plan", controller.getFormatPlan);
router.post("/:id/categories/:categoryId/seeds", controller.applySeeds);
router.post("/:id/categories/:categoryId/bracket/swap", controller.swapBracketSlots);
router.get("/:id/categories/:categoryId/zones", controller.getZones);
router.post("/:id/categories/:categoryId/zone-matches/:matchId/result", controller.recordZoneResult);
router.post("/:id/categories/:categoryId/zones/:zone/draw", controller.setZoneDraw);
router.post("/:id/categories/:categoryId/playoff", controller.generatePlayoff);
router.post("/:id/schedule/propose", controller.proposeSchedule);

// Admin edits a pair's blocked times, player slot 1 or 2.
router.get("/:id/categories/:categoryId/teams/:teamId/availability", controller.getTeamAvailability);
router.put("/:id/categories/:categoryId/teams/:teamId/availability/:player", controller.saveTeamAvailability);
router.post("/:id/schedule/:kind/:matchId/confirm", controller.confirmScheduledMatch);
router.post("/:id/schedule/:kind/:matchId/pick", controller.pickScheduledMatch);

router.get("/circuit/ranking", controller.getCircuitRanking);
router.get("/:id", controller.getTournament);
router.put("/:id", controller.updateTournament);
router.delete("/:id", controller.deleteTournament);

module.exports = router;
