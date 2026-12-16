import { createDb } from "@beholder/db";
import { databaseEnv } from "./env.server";

export const db = createDb(databaseEnv());
