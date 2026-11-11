import { Router } from "express";
import { login, logout, me, refresh } from "./auth.controller.js";
import { requireAuth } from "../../middlewares/auth.js";

const router = Router();

router.post("/login", login);
router.post("/refresh", refresh);
router.post("/logout", logout);
router.get("/me", requireAuth, me);

export { router as authRoutes };
