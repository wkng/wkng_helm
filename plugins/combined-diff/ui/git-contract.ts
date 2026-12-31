import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { createGitContract } from "../shared/diff/git-contract";

export * from "../shared/diff/git-contract";
export const gitContract = createGitContract(z, defineRpcContract);
