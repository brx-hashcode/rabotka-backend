import {
  BUSINESS_IDENTITY_SELECT,
  publicEmployerContact,
  publicEmployerFullName,
} from '../business/public-employer';
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  Inject,
} from '@nestjs/common';
import Redis from 'ioredis';
import { isCfa } from '../../common/services/fx/local-price';
import { jobLocationLabel } from '../../common/utils/job-location.util';
import { PrismaService } from '../../common/services/prisma/prisma.service';
import { DocumentService } from '../document/document.service';
import { DocumentCategory, EmploymentType, PaymentFlow } from '@prisma/client';
import {
  computeContractPublicReference,
  contractDescriptionSummary,
  resolveMissionPeriodForContractPdf,
  paymentFlowPayModeFr,
  paymentFlowFrequencyFr,
} from './contract-template.helpers';
import {
  REDIS_CONNECTION,
  REDIS_KEY_PREFIX,
} from '../../common/services/redis/redis.constants';

export type ContractItem = {
  id: string;
  applicationId: string;
  templateVersion: number;
  status: string;
  createdAt: string;
};

@Injectable()
export class ContractService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documentService: DocumentService,
    @Inject(REDIS_CONNECTION) private readonly redis: Redis,
  ) {}

  async create(applicationId: string): Promise<ContractItem> {
    const existing = await this.prisma.contract.findUnique({
      where: { application_id: applicationId },
    });
    if (existing) {
      return this.mapContract(existing);
    }

    const contract = await this.prisma.contract.create({
      data: { application_id: applicationId },
    });
    return this.mapContract(contract);
  }

  async download(
    contractId: string,
    requestingProfileId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const contract = await this.loadContractForPdf(contractId);

    const { application } = contract;
    const isWorker = application.worker_id === requestingProfileId;
    const isEmployer =
      application.job_offer.employer_id === requestingProfileId;
    if (!isWorker && !isEmployer) {
      throw new ForbiddenException('Not authorized to access this contract');
    }

    const template = await this.prisma.document.findFirst({
      where: { category: DocumentCategory.CONTRACT },
      orderBy: { created_at: 'desc' },
    });
    if (!template) throw new NotFoundException('No CONTRACT template found');

    const job = application.job_offer;
    const worker = application.worker;
    const filename = `contrat_${worker.last_name}_${job.title.replaceAll(/[^a-zA-Z0-9]/g, '_')}.pdf`;

    const cacheKey = `${REDIS_KEY_PREFIX}pdf:contract:${contractId}:${template.id}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) return { buffer: Buffer.from(cached, 'base64'), filename };

    const data = this.buildContractTemplateData(contract);
    const buffer = await this.documentService.fillDocumentTemplateAsPdf(
      template.id,
      data,
    );

    await Promise.all([
      this.redis.set(cacheKey, buffer.toString('base64')),
      this.prisma.contract.update({
        where: { id: contractId },
        data: { status: 'DOWNLOADED' },
      }),
    ]);

    return { buffer, filename };
  }

  async downloadAsAdmin(
    contractId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const contract = await this.loadContractForPdf(contractId);

    const template = await this.prisma.document.findFirst({
      where: { category: DocumentCategory.CONTRACT },
      orderBy: { created_at: 'desc' },
    });
    if (!template) throw new NotFoundException('No CONTRACT template found');

    const job = contract.application.job_offer;
    const worker = contract.application.worker;
    const filename = `contrat_${worker.last_name}_${job.title.replaceAll(/[^a-zA-Z0-9]/g, '_')}.pdf`;

    const cacheKey = `${REDIS_KEY_PREFIX}pdf:contract:${contractId}:${template.id}`;
    const cached = await this.redis.get(cacheKey);
    if (cached) return { buffer: Buffer.from(cached, 'base64'), filename };

    const data = this.buildContractTemplateData(contract);
    const buffer = await this.documentService.fillDocumentTemplateAsPdf(
      template.id,
      data,
    );

    await this.redis.set(cacheKey, buffer.toString('base64'));
    return { buffer, filename };
  }

  async findByApplication(applicationId: string): Promise<ContractItem | null> {
    const contract = await this.prisma.contract.findUnique({
      where: { application_id: applicationId },
    });
    return contract ? this.mapContract(contract) : null;
  }

  private async loadContractForPdf(contractId: string) {
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
      include: {
        application: {
          include: {
            job_offer: {
              include: {
                employer: {
                  include: { business: BUSINESS_IDENTITY_SELECT.business },
                },
              },
            },
            worker: true,
          },
        },
      },
    });
    if (!contract) throw new NotFoundException('Contract not found');
    return contract;
  }

  /**
   * MISSION, MONTHLY: END_DATE = contract.created_at (acceptance proxy) + 30 UTC calendar days.
   * MISSION, other payment flows: END from scheduled_at + note-based duration (or 1 day).
   * CDD / CDI / STAGE: no dates and a "à convenir" term — nothing here knows when
   * the engagement begins or ends, and inventing it would put a falsehood on a
   * legal document.
   */
  private buildContractTemplateData(contract: {
    id: string;
    created_at: Date;
    application: {
      job_offer: {
        title: string;
        description: string;
        address: string | null;
        amount: { toString(): string } | null;
        /** The currency `amount` is in (USD in the DRC); XAF when missing. */
        currency?: string | null;
        payment_flow: PaymentFlow | null;
        employment_type: EmploymentType | null;
        scheduled_at: Date | null;
        note: string | null;
        employer: {
          first_name: string;
          last_name: string;
          email: string | null;
          phone: string;
          is_business?: boolean | null;
          business?: {
            name: string;
            phone: string | null;
            email: string | null;
            deleted_at: Date | null;
          } | null;
        };
      };
      worker: {
        first_name: string;
        last_name: string;
        email: string | null;
        phone: string;
      };
    };
  }): Record<string, string> {
    const s = (v: string | null | undefined) => v ?? '-';
    const job = contract.application.job_offer;
    const worker = contract.application.worker;
    const employer = job.employer;

    const publicId = computeContractPublicReference({
      contractId: contract.id,
      createdAt: contract.created_at,
    });
    const period = resolveMissionPeriodForContractPdf({
      scheduledAt: job.scheduled_at ? new Date(job.scheduled_at) : null,
      contractCreatedAt: contract.created_at,
      paymentFlow: job.payment_flow,
      jobNote: job.note,
      employmentType: job.employment_type,
    });
    const startStr = period.startDate
      ? period.startDate.toLocaleDateString('fr-FR')
      : '-';
    const endStr = period.endDate
      ? period.endDate.toLocaleDateString('fr-FR')
      : '-';

    const amountFormatted =
      job.amount == null ? '-' : Number(job.amount).toLocaleString('fr-FR');
    const currencyCode = isCfa(job.currency ?? 'XAF')
      ? 'FCFA'
      : (job.currency ?? 'XAF');

    // The party is the organisation for a business; its owner stays named
    // below (EMPLOYER_FIRST/LAST_NAME) as the one who represents it.
    const employerName = publicEmployerFullName(employer) || '-';
    const employerContact = publicEmployerContact(employer);
    const workerFullname =
      `${worker.first_name} ${worker.last_name}`.trim() || '-';

    return {
      CONTRACT_ID: publicId,
      CONTRACT_UUID: contract.id,
      START_DATE: startStr,
      END_DATE: endStr,
      DURATION: period.durationLabel,
      EMPLOYER_NAME: employerName,
      EMPLOYER_PHONE: s(employerContact.phone),
      EMPLOYER_EMAIL: s(employerContact.email),
      WORKER_FULLNAME: workerFullname,
      WORKER_PHONE: s(worker.phone),
      WORKER_EMAIL: s(worker.email),
      JOB_TITLE: s(job.title),
      // Cut to what the mission table can hold — a long description used to
      // push the row past the page and take the layout with it. The full text
      // stays on the job offer, which both parties can open.
      JOB_DESCRIPTION: contractDescriptionSummary(job.description),
      JOB_LOCATION: s(jobLocationLabel(job)),
      PAY_MODE: paymentFlowPayModeFr(job.payment_flow),
      PAY_FREQUENCY: paymentFlowFrequencyFr(job.payment_flow),
      AMOUNT: amountFormatted,
      // The offer's currency, by its code in a contract (« FCFA », « USD »:
      // « $ » could be read as several currencies), and the amount with it,
      // for a template that says « [AMOUNT] [CURRENCY] » or
      // « [AMOUNT_WITH_CURRENCY] ».
      CURRENCY: currencyCode,
      AMOUNT_WITH_CURRENCY:
        job.amount == null ? '-' : `${amountFormatted} ${currencyCode}`,
      WORKER_FIRST_NAME: s(worker.first_name),
      WORKER_LAST_NAME: s(worker.last_name),
      EMPLOYER_FIRST_NAME: s(employer.first_name),
      EMPLOYER_LAST_NAME: s(employer.last_name),
      JOB_ADDRESS: s(jobLocationLabel(job)),
      JOB_AMOUNT: job.amount == null ? '-' : job.amount.toString(),
      JOB_PAYMENT_FLOW: s(job.payment_flow),
      JOB_DATE: startStr,
      GENERATED_DATE: contract.created_at.toLocaleDateString('fr-FR'),
    };
  }

  private mapContract(c: {
    id: string;
    application_id: string;
    template_version: number;
    status: string;
    created_at: Date;
  }): ContractItem {
    return {
      id: c.id,
      applicationId: c.application_id,
      templateVersion: c.template_version,
      status: c.status,
      createdAt: c.created_at.toISOString(),
    };
  }
}
