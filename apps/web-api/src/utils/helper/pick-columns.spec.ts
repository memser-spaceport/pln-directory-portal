import { pickColumns } from './helper';

describe('pickColumns', () => {
  it('keeps only the listed columns', () => {
    const data = { uid: 'u1', title: 'Engineer', description: null, label: 'x', note: 'y' };
    const columns = { uid: 'uid', title: 'title', description: 'description', location: 'location' };

    expect(pickColumns(data, columns)).toStrictEqual({ uid: 'u1', title: 'Engineer', description: null });
  });
});
