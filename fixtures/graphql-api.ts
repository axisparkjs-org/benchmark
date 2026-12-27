/**
 * The GraphQL API of the suites of `@axisparkjs/graphql`: the same schema resolved by AxiSpark.js resolvers, and by plain resolvers of
 * `graphql-js` for the references without the framework.
 */
import { buildSchema, type GraphQLObjectType, type GraphQLSchema } from 'graphql';
import { Args, GraphQLResolver, Parent, Query, ResolveField, Subscription } from '@axisparkjs/graphql';

export const SDL = `
type Query {
    user(id: ID!): User
    users: [User!]!
}

type Subscription {
    tick: Int!
}

type User {
    id: ID!
    name: String!
    posts: [Post!]!
}

type Post {
    id: ID!
    title: String!
}
`;

/** Users of the `users` query: each one resolves its `posts` field, so the query runs 1 + 50 resolvers. */
export const USER_COUNT = 50;

interface User {
    id: string;
    name: string;
}

const USERS: User[] = Array.from({ length: USER_COUNT }, (_, index) => ({ id: String(index), name: `User ${index}` }));

function postsOf(user: User) {
    return [
        { id: `${user.id}-1`, title: 'First' },
        { id: `${user.id}-2`, title: 'Second' }
    ];
}

function userOf(id: string) {
    return USERS.find((user) => user.id === id);
}

export const QUERIES = {
    /** One root field. */
    root: '{ user(id: "7") { id name } }',
    /** One root field and one `@ResolveField()` per user. */
    nested: '{ users { id name posts { id title } } }',
    /** A subscription that sends one event and completes. */
    subscription: 'subscription { tick }'
};

@GraphQLResolver()
export class UserResolver {
    @Query()
    user(@Args('id') id: string) {
        return userOf(id);
    }

    @Query()
    users() {
        return USERS;
    }

    @Subscription()
    async *tick() {
        yield 1;
    }
}

@GraphQLResolver('User')
export class UserFieldsResolver {
    @ResolveField()
    posts(@Parent() user: User) {
        return postsOf(user);
    }
}

/** The same schema with plain `graphql-js` resolvers. */
export function rawSchema(): GraphQLSchema {
    const schema = buildSchema(SDL);
    const query = (schema.getType('Query') as GraphQLObjectType).getFields();
    query.user.resolve = (_parent, args: { id: string }) => userOf(args.id);
    query.users.resolve = () => USERS;
    (schema.getType('User') as GraphQLObjectType).getFields().posts.resolve = (user: User) => postsOf(user);
    const tick = (schema.getType('Subscription') as GraphQLObjectType).getFields().tick;
    tick.subscribe = async function* () {
        yield 1;
    };
    tick.resolve = (value) => value;
    return schema;
}

/** Fails if the result of a query is not the expected one, so a suite never measures an error path by accident. */
export function expectData(name: keyof typeof QUERIES, result: { data?: unknown; errors?: unknown }): void {
    if (result.errors) throw new Error(`The ${name} query failed: ${JSON.stringify(result.errors)}`);
    const data = result.data as { user?: { id: string }; users?: { posts: unknown[] }[]; tick?: number };
    const valid = name === 'root' ? data?.user?.id === '7' : name === 'nested' ? data?.users?.length === USER_COUNT && data.users.every((user) => user.posts.length === 2) : data?.tick === 1;
    if (!valid) throw new Error(`Unexpected result of the ${name} query: ${JSON.stringify(result.data).slice(0, 200)}`);
}
