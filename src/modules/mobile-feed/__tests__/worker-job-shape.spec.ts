import { toWorkerJobShape } from '../worker-job-shape';

describe('toWorkerJobShape', () => {
  const offer = {
    id: 'o1',
    is_remote: true,
    employment_type: 'CDI' as const,
    country_name: 'Congo',
    city: 'Brazzaville',
  };

  it('renames the three camelCase fields and passes the rest', () => {
    expect(toWorkerJobShape(offer)).toEqual({
      id: 'o1',
      city: 'Brazzaville',
      isRemote: true,
      employmentType: 'CDI',
      countryName: 'Congo',
    });
  });

  it('never gives a worker which answers pass, nor their points', () => {
    const shaped = toWorkerJobShape({
      ...offer,
      questions: [
        {
          id: 'q1',
          kind: 'YES_NO' as const,
          label: 'Permis B ?',
          options: [],
          required: true,
          knockout: true,
          accepted: ['yes'],
          scoring: { yes: 10, no: 0 },
        },
      ],
    });
    expect(shaped.questions).toEqual([
      {
        id: 'q1',
        kind: 'YES_NO',
        label: 'Permis B ?',
        options: [],
        required: true,
      },
    ]);
    expect(JSON.stringify(shaped)).not.toMatch(/accepted|knockout|scoring/);
  });
});
