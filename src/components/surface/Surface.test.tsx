import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { Band, ColophonLink, isRedundantKicker } from './Surface';

describe('Surface kicker deduplication', () => {
  it('suppresses exact or prefix-duplicate English kickers while keeping bilingual kickers', () => {
    expect(isRedundantKicker('ORBIT STUDIO', 'Orbit Studio')).toBe(true);
    expect(isRedundantKicker('MEMORY ATLAS', 'Memory Atlas & Workbenches')).toBe(true);
    expect(isRedundantKicker('ORBIT STUDIO', '星轨工坊')).toBe(false);
    expect(isRedundantKicker('DIAGNOSTIC CENTER', 'Health & Diagnostics')).toBe(false);
  });

  it('hides redundant kicker in Band and ColophonLink in English mode', () => {
    render(
      <MemoryRouter>
        <Band numeral="III" headingId="studio" kicker="ORBIT STUDIO" title="Orbit Studio">
          <ColophonLink
            kicker="VAULT & SYSTEM"
            title="Vault & System"
            description="Diagnostics"
            to="/maintenance/health"
          />
        </Band>
      </MemoryRouter>,
    );

    expect(screen.queryByText('ORBIT STUDIO')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Orbit Studio' })).toBeInTheDocument();
    expect(screen.queryByText('VAULT & SYSTEM')).not.toBeInTheDocument();
    expect(screen.getByText('Vault & System')).toBeInTheDocument();
  });

  it('preserves bilingual English kicker above Chinese title', () => {
    render(
      <Band numeral="III" headingId="studio-zh" kicker="ORBIT STUDIO" title="星轨工坊">
        <div />
      </Band>,
    );

    expect(screen.getByText('ORBIT STUDIO')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '星轨工坊' })).toBeInTheDocument();
  });
});
