## MODIFIED Requirements

### Requirement: CAS-24. No ratings, and the candidate's own verb

The prompt SHALL ask for the main skills, forbid words that rate the person or a skill, and ask for the verb of the CV ("maintained", not "built") with no second verb added ("builds and maintains"). It SHALL also ask to keep who the person did the work with, in role words only ("together with", "with assistants", "jointly", "co-"), without a name or a number, or to leave that work out, and never to give shared work to the person alone. No check of the answer enforces this. An answer SHALL be rejected with `RATING_NOT_IN_SOURCE` when it has such a word ("strong", "excellent", "extensive", "deep", "expert", "proven", "highly skilled", "solid" and the like) that is not in the role, skills, titles, descriptions or bio as sent. An employer with the word ("Strong Compute") does not allow it. "Skilled in" and "experienced" are allowed, and so are fixed terms such as "deep learning", which are no rating in any CV and allow none.

A text that names an employer SHALL be rejected with `VERB_NOT_IN_JOB` when it has "built", "led", "designed", "created", "founded", "architected", "spearheaded", "drove", "owned", "rebuilt" or "redesigned" in any form, and no job at that employer has the verb or its noun ("builder", "designer") in its title or description. A job described in another language is skipped.

#### Scenario: Another claim than the CV

- **GIVEN** a job whose text is "Keeps the Airflow pipelines"
- **WHEN** the model answers with "Builds Airflow pipelines at Saltmarsh Analytics"
- **THEN** the answer is rejected with `VERB_NOT_IN_JOB`

#### Scenario: Shared work

- **GIVEN** a job whose text is "Planned the exhibition jointly with the curator"
- **WHEN** the model is asked for a summary
- **THEN** the prompt asks it to keep "jointly with the curator" or to leave the exhibition out, and an answer that does neither is not rejected for it

#### Scenario: A rating of the model

- **GIVEN** a CV that lists Go and rates nothing
- **WHEN** the model answers with "Backend engineer with strong skills in Go"
- **THEN** the answer is rejected with `RATING_NOT_IN_SOURCE`

#### Scenario: A word of the candidate

- **GIVEN** a CV with "Strong typing for payments"
- **WHEN** the model answers with "Worked on strong typing"
- **THEN** the word is not a reason to reject it
