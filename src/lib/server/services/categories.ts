import { eq } from 'drizzle-orm';
import { db } from '$lib/server/db';
import { categories } from '$lib/server/db/content';

export interface CategoryInsert {
	name: string;
	slug: string;
	sourceLang: string;
}

/**
 * Inserts a category, letting the first one take the fallback slot.
 *
 * `posts.category_id` is NOT NULL, so a database without a default category
 * cannot save an uncategorized post. The read and the insert share one
 * transaction so a second create sees the first category's flag.
 */
export async function insertCategory(input: CategoryInsert) {
	return db.transaction(async (tx) => {
		const [existingDefault] = await tx
			.select({ id: categories.id })
			.from(categories)
			.where(eq(categories.isDefault, true))
			.limit(1);

		const [row] = await tx
			.insert(categories)
			.values({ ...input, isDefault: !existingDefault })
			.returning({ id: categories.id, name: categories.name, slug: categories.slug });
		return row;
	});
}
