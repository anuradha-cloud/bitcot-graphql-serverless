import http from 'http';
import { buildSchema } from 'graphql';
import { createHandler } from 'graphql-http/lib/use/http';

const schema = buildSchema(`
  type Task {
    id: ID!
    title: String!
    status: String!
  }
  type Query {
    health: String!
    tasks: [Task!]!
  }
  type Mutation {
    createTask(title: String!): Task!
  }
`);

const rootValue = {
  health: () => 'GraphQL Fargate Server Healthy',
  tasks: () => [{ id: '1', title: 'Serverless GraphQL + RDS Setup', status: 'ACTIVE' }],
  createTask: ({ title }: { title: string }) => ({ id: Date.now().toString(), title, status: 'CREATED' }),
};

const gqlHandler = createHandler({ schema, rootValue });

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'private-graphql-fargate' }));
    return;
  }
  if (req.url?.startsWith('/graphql')) {
    gqlHandler(req, res);
    return;
  }
  res.writeHead(404);
  res.end('Not Found');
});

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => console.log(`Private GraphQL server listening on port ${PORT}`));