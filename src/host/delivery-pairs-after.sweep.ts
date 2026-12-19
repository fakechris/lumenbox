import { useTempDirCleanup } from "../testing/temp-dir.ts";
import { pairsAt } from "./testing/delivery-pairs.ts";

useTempDirCleanup();
pairsAt("after-submit");
