import { blogFeed } from '../lib/blog-feed';

export const GET = (context) => blogFeed(context, 'en');
