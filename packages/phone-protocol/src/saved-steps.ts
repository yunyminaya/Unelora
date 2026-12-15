/** Set on the reply of a request whose computer steps were saved (`learned`) or that was answered from saved steps
 * with no AI (`replayed`), as `WireMessage.savedSteps`. With `browser` the steps ran in the bot's browser and the AI
 * answered from the page they ended at. Clients that do not know it ignore it. */
export interface SavedStepsMark { recipeId: string; learned?: true; replayed?: true; browser?: true }
