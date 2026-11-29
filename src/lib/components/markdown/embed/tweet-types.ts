export interface TweetUser {
	name: string;
	screenName: string;
	avatarUrl?: string;
	verified?: boolean;
}

export type TweetMedia =
	| {
			kind: 'photo';
			url: string;
			alt?: string;
	  }
	| {
			kind: 'video';
			url: string;
			poster?: string;
			alt?: string;
			gif?: boolean;
	  };

/** Whitelisted projection served by /api/tweet-meta. */
export interface TweetMeta {
	id: string;
	text: string;
	lang?: string;
	createdAt?: string;
	user: TweetUser;
	favoriteCount?: number;
	replyCount?: number;
	media: TweetMedia[];
}
