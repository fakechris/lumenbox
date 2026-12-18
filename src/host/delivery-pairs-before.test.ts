import { pairsAt } from "../testing/delivery-pairs.ts";
import { useTempDirCleanup } from "../testing/temp-dir.ts";

useTempDirCleanup();
pairsAt("before-submit");
