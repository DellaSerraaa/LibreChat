import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { TecnofitClient } from './client';

interface TecnofitServerConfig {
  apiKey: string;
  apiSecret: string;
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  tokenRefreshSkewMs: number;
  pageLimitMax: number;
  defaultCompanyId?: number;
}

type ToolOutput = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

const paginationFields = {
  page: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).optional(),
  companyId: z.number().int().min(1).optional(),
};

function parsePositiveInteger(name: string, fallback: number): number {
  const rawValue = process.env[name];
  if (rawValue == null || rawValue.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (Number.isNaN(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name}: expected positive integer`);
  }
  return parsed;
}

function parseNonNegativeInteger(name: string, fallback: number): number {
  const rawValue = process.env[name];
  if (rawValue == null || rawValue.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    throw new Error(`Invalid ${name}: expected non-negative integer`);
  }
  return parsed;
}

function parseOptionalPositiveInteger(name: string): number | undefined {
  const rawValue = process.env[name];
  if (rawValue == null || rawValue.trim() === '') {
    return undefined;
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (Number.isNaN(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${name}: expected positive integer`);
  }
  return parsed;
}

function getRequiredEnv(name: string): string {
  const value = process.env[name];
  if (value == null || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value.trim();
}

function loadConfigFromEnv(): TecnofitServerConfig {
  const config = {
    apiKey: getRequiredEnv('TECNOFIT_API_KEY'),
    apiSecret: getRequiredEnv('TECNOFIT_API_SECRET'),
    baseUrl: process.env.TECNOFIT_BASE_URL?.trim() || 'https://integracao.tecnofit.com.br',
    timeoutMs: parsePositiveInteger('TECNOFIT_TIMEOUT_MS', 20000),
    maxRetries: parseNonNegativeInteger('TECNOFIT_MAX_RETRIES', 2),
    tokenRefreshSkewMs: parsePositiveInteger('TECNOFIT_TOKEN_REFRESH_SKEW_MS', 60000),
    pageLimitMax: parsePositiveInteger('TECNOFIT_PAGE_LIMIT_MAX', 100),
    defaultCompanyId: parseOptionalPositiveInteger('TECNOFIT_DEFAULT_COMPANY_ID'),
  };
  const parsed = z
    .object({
      apiKey: z.string().min(1),
      apiSecret: z.string().min(1),
      baseUrl: z.string().url(),
      timeoutMs: z.number().int().positive(),
      maxRetries: z.number().int().nonnegative(),
      tokenRefreshSkewMs: z.number().int().positive(),
      pageLimitMax: z.number().int().positive(),
      defaultCompanyId: z.number().int().positive().optional(),
    })
    .parse(config);
  return parsed;
}

function toToolOutput(payload: unknown): ToolOutput {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function toErrorOutput(error: unknown): ToolOutput {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: message,
      },
    ],
  };
}

async function runTool<T>(handler: () => Promise<T>): Promise<ToolOutput> {
  try {
    const payload = await handler();
    return toToolOutput(payload);
  } catch (error) {
    return toErrorOutput(error);
  }
}

function registerTools(server: McpServer, client: TecnofitClient): void {
  server.registerTool(
    'tecnofit_list_companies',
    {
      title: 'Tecnofit: List Companies',
      description: 'Lista empresas da conta integrada Tecnofit.',
      inputSchema: {
        ...paginationFields,
      },
    },
    async (params) =>
      runTool(async () =>
        client.listCompanies({
          page: params.page,
          limit: params.limit,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_contracts',
    {
      title: 'Tecnofit: List Contracts',
      description: 'Lista contratos da empresa com filtros de modalidade e renovacao.',
      inputSchema: {
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id', 'name']).optional(),
        dueDateType: z.enum(['session', 'period', 'monthly']).optional(),
        allowAutomaticRenew: z.enum(['0', '1']).optional(),
        modalityId: z.number().int().min(1).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.listContracts({
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          dueDateType: params.dueDateType,
          allowAutomaticRenew: params.allowAutomaticRenew,
          modalityId: params.modalityId,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_customers',
    {
      title: 'Tecnofit: List Customers',
      description:
        'Lista clientes/alunos/prospects com filtros de status, tipo, genero e janela de criacao. Use companyId quando houver mais de uma unidade. Para analises, retorne agregados e amostra antes de registros brutos. Respeite enums e parametros exatamente como definidos no schema.',
      inputSchema: {
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id', 'name', 'createdAt']).optional(),
        status: z
          .enum([
            'active',
            'blocked',
            'cancelled',
            'restricted',
            'onLeave',
            'noContract',
            'prospect',
            'pass',
          ])
          .optional(),
        createStartDate: z.string().optional(),
        createEndDate: z.string().optional(),
        gender: z.enum(['F', 'M']).optional(),
        type: z.enum(['customer', 'prospect']).optional(),
        email: z.string().email().optional(),
        cpf: z.string().min(11).max(14).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.listCustomers({
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          status: params.status,
          createStartDate: params.createStartDate,
          createEndDate: params.createEndDate,
          gender: params.gender,
          type: params.type,
          email: params.email,
          cpf: params.cpf,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_get_customer',
    {
      title: 'Tecnofit: Get Customer',
      description: 'Consulta um cliente especifico por ID.',
      inputSchema: {
        customerId: z.number().int().min(1),
        companyId: z.number().int().min(1).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getCustomer({
          customerId: params.customerId,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_get_customer_addresses',
    {
      title: 'Tecnofit: Get Customer Addresses',
      description: 'Lista enderecos de um cliente por ID.',
      inputSchema: {
        customerId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id']).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getCustomerAddresses({
          customerId: params.customerId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_customer_addresses',
    {
      title: 'Tecnofit: List Customer Addresses',
      description: 'Alias para listar enderecos de um cliente por ID.',
      inputSchema: {
        customerId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id']).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getCustomerAddresses({
          customerId: params.customerId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_get_customer_contacts',
    {
      title: 'Tecnofit: Get Customer Contacts',
      description: 'Lista contatos de um cliente por ID.',
      inputSchema: {
        customerId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id']).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getCustomerContacts({
          customerId: params.customerId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_customer_contacts',
    {
      title: 'Tecnofit: List Customer Contacts',
      description: 'Alias para listar contatos de um cliente por ID.',
      inputSchema: {
        customerId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id']).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getCustomerContacts({
          customerId: params.customerId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_get_customer_attendances',
    {
      title: 'Tecnofit: Get Customer Attendances',
      description: 'Lista frequencias de um cliente por ID e periodo.',
      inputSchema: {
        customerId: z.number().int().min(1),
        startDate: z.string().regex(dateRegex),
        endDate: z.string().regex(dateRegex),
        type: z.enum(['turnstile', 'class', 'crossfit']).optional(),
        ...paginationFields,
      },
    },
    async (params) =>
      runTool(async () =>
        client.getCustomerAttendances({
          customerId: params.customerId,
          startDate: params.startDate,
          endDate: params.endDate,
          type: params.type,
          page: params.page,
          limit: params.limit,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_customer_attendances',
    {
      title: 'Tecnofit: List Customer Attendances',
      description: 'Alias para listar frequencias de um cliente por ID e periodo.',
      inputSchema: {
        customerId: z.number().int().min(1),
        startDate: z.string().regex(dateRegex),
        endDate: z.string().regex(dateRegex),
        type: z.enum(['turnstile', 'class', 'crossfit']).optional(),
        ...paginationFields,
      },
    },
    async (params) =>
      runTool(async () =>
        client.getCustomerAttendances({
          customerId: params.customerId,
          startDate: params.startDate,
          endDate: params.endDate,
          type: params.type,
          page: params.page,
          limit: params.limit,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_customer_contracts',
    {
      title: 'Tecnofit: List Customer Contracts',
      description: 'Lista contratos vinculados a um cliente.',
      inputSchema: {
        customerId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id', 'name']).optional(),
        status: z
          .enum([
            'active',
            'blocked',
            'cancelled',
            'onLeave',
            'pendingPayment',
            'finished',
            'waitingStart',
          ])
          .optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.listCustomerContracts({
          customerId: params.customerId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          status: params.status,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_get_customer_contracts',
    {
      title: 'Tecnofit: Get Customer Contracts',
      description: 'Alias para listar contratos vinculados a um cliente.',
      inputSchema: {
        customerId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id', 'name']).optional(),
        status: z
          .enum([
            'active',
            'blocked',
            'cancelled',
            'onLeave',
            'pendingPayment',
            'finished',
            'waitingStart',
          ])
          .optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.listCustomerContracts({
          customerId: params.customerId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          status: params.status,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_get_customer_sales',
    {
      title: 'Tecnofit: Get Customer Sales',
      description: 'Lista vendas de um cliente por ID.',
      inputSchema: {
        customerId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id', 'saleDate']).optional(),
        status: z.enum(['paid', 'outsorced', 'expiresToday', 'notYetDue', 'overdue']).optional(),
        saleStartDate: z.string().regex(dateRegex).optional(),
        saleEndDate: z.string().regex(dateRegex).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getCustomerSales({
          customerId: params.customerId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          status: params.status,
          saleStartDate: params.saleStartDate,
          saleEndDate: params.saleEndDate,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_customer_sales',
    {
      title: 'Tecnofit: List Customer Sales',
      description: 'Alias para listar vendas de um cliente por ID.',
      inputSchema: {
        customerId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id', 'saleDate']).optional(),
        status: z.enum(['paid', 'outsorced', 'expiresToday', 'notYetDue', 'overdue']).optional(),
        saleStartDate: z.string().regex(dateRegex).optional(),
        saleEndDate: z.string().regex(dateRegex).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getCustomerSales({
          customerId: params.customerId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          status: params.status,
          saleStartDate: params.saleStartDate,
          saleEndDate: params.saleEndDate,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_attendances',
    {
      title: 'Tecnofit: List Attendances',
      description:
        'Lista frequencias da empresa em um intervalo de datas. Use companyId quando houver mais de uma unidade. Para analises, sintetize por periodo/turma/status antes de listar eventos brutos. Respeite enums e parametros exatamente como definidos no schema.',
      inputSchema: {
        ...paginationFields,
        startDate: z.string().regex(dateRegex),
        endDate: z.string().regex(dateRegex),
        type: z.enum(['turnstile', 'class', 'crossfit']),
      },
    },
    async (params) =>
      runTool(async () =>
        client.listAttendances({
          startDate: params.startDate,
          endDate: params.endDate,
          type: params.type,
          page: params.page,
          limit: params.limit,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_employees',
    {
      title: 'Tecnofit: List Employees',
      description:
        'Lista funcionarios da empresa. Use companyId quando houver mais de uma unidade. Para analises, priorize recortes por tipo e consolidacoes antes de registros detalhados. Respeite enums e parametros exatamente como definidos no schema.',
      inputSchema: {
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id', 'name']).optional(),
        type: z
          .enum(['consultant', 'teacher', 'manager', 'evaluator', 'withoutAccess', 'coach'])
          .optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.listEmployees({
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          type: params.type,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_get_employee',
    {
      title: 'Tecnofit: Get Employee',
      description: 'Consulta um funcionario especifico por ID.',
      inputSchema: {
        employeeId: z.number().int().min(1),
        companyId: z.number().int().min(1).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getEmployee({
          employeeId: params.employeeId,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_get_employee_addresses',
    {
      title: 'Tecnofit: Get Employee Addresses',
      description: 'Lista enderecos de um funcionario por ID.',
      inputSchema: {
        employeeId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id']).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getEmployeeAddresses({
          employeeId: params.employeeId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_employee_addresses',
    {
      title: 'Tecnofit: List Employee Addresses',
      description: 'Alias para listar enderecos de um funcionario por ID.',
      inputSchema: {
        employeeId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id']).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getEmployeeAddresses({
          employeeId: params.employeeId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_get_employee_contacts',
    {
      title: 'Tecnofit: Get Employee Contacts',
      description: 'Lista contatos de um funcionario por ID.',
      inputSchema: {
        employeeId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id']).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getEmployeeContacts({
          employeeId: params.employeeId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_employee_contacts',
    {
      title: 'Tecnofit: List Employee Contacts',
      description: 'Alias para listar contatos de um funcionario por ID.',
      inputSchema: {
        employeeId: z.number().int().min(1),
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id']).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getEmployeeContacts({
          employeeId: params.employeeId,
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_modalities',
    {
      title: 'Tecnofit: List Modalities',
      description: 'Lista modalidades dos contratos.',
      inputSchema: {
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id', 'name']).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.listModalities({
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_products',
    {
      title: 'Tecnofit: List Products',
      description: 'Lista produtos cadastrados.',
      inputSchema: {
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id', 'name', 'createdAt']).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.listProducts({
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_get_product',
    {
      title: 'Tecnofit: Get Product',
      description: 'Consulta um produto especifico por ID.',
      inputSchema: {
        productId: z.number().int().min(1),
        companyId: z.number().int().min(1).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.getProduct({
          productId: params.productId,
          companyId: params.companyId,
        }),
      ),
  );

  server.registerTool(
    'tecnofit_list_receivables',
    {
      title: 'Tecnofit: List Receivables',
      description: 'Lista recebiveis financeiros da empresa.',
      inputSchema: {
        ...paginationFields,
        sort: z.enum(['asc', 'desc']).optional(),
        order: z.enum(['id']).optional(),
        confirmed: z.enum(['0', '1']).optional(),
        origin: z
          .enum([
            'counter',
            'online',
            'app',
            'manualRenewal',
            'automaticRenewal',
            'onlineSale',
            'onePage',
          ])
          .optional(),
        receivedStartDate: z.string().regex(dateRegex).optional(),
        receivedEndDate: z.string().regex(dateRegex).optional(),
      },
    },
    async (params) =>
      runTool(async () =>
        client.listReceivables({
          page: params.page,
          limit: params.limit,
          sort: params.sort,
          order: params.order,
          confirmed: params.confirmed,
          origin: params.origin,
          receivedStartDate: params.receivedStartDate,
          receivedEndDate: params.receivedEndDate,
          companyId: params.companyId,
        }),
      ),
  );
}

async function startServer(): Promise<void> {
  const config = loadConfigFromEnv();
  const client = new TecnofitClient(config);
  const server = new McpServer(
    {
      name: 'tecnofit-tools',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  registerTools(server, client);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

startServer().catch((error) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`[tecnofit-mcp] fatal: ${message}\n`);
  process.exit(1);
});
