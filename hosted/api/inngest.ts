import { serve } from 'inngest/node';
import { inngest } from '../server/inngest.mjs';
import { publishYoutubePublication } from '../server/publication-worker.mjs';

export const maxDuration = 300;

export default serve({ client: inngest, functions: [publishYoutubePublication] });
