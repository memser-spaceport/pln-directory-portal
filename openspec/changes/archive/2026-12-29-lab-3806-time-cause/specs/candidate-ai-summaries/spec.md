## MODIFIED Requirements

### Requirement: CAS-21. The log of a call

Every model call SHALL write one log line that starts with `candidate summary call:`, with the member uid, the start of the input hash, the model, the tokens when the provider returns them, the milliseconds, the outcome (`READY` or an error code), the attempt, and whether it is the first or second question of the run. A quick retry (CAS-16) has the same question number as the call before it. The line of an answer that the checks rejected SHALL also have every code of the rejection once (`codes`; the outcome is the first of them) and, when the answer has the right shape, the number of characters of its brief (`briefLength`) and of each point (`pointLengths`). For each text of the answer that was rejected with `TIME_NOT_IN_DATA` it SHALL have one entry in `timeMisses`, with the cause in one fixed word and whether the sentence has the first two words of an employer of the data (`employerStart`):

- `no-employer`: a time of the data in a sentence with no employer of the data (a shortened name counts as none);
- `unclear`: the employer is there, but the sentence does not tie the time to it;
- `other-value`: the time of another job, or a skill beside it that this job does not name;
- `not-a-known-time`: no job has this time, or a word such as "over" changes it.

The cause SHALL NOT change which answers pass. The line SHALL hold no name and no text of the candidate or of the model.

#### Scenario: A rejected answer

- **GIVEN** a first answer that the checks reject and a second one that passes
- **WHEN** the run ends
- **THEN** there are two lines with the same input hash, one with the rejection code and one with `READY`

#### Scenario: An answer that breaks two rules

- **GIVEN** an answer with a point of 214 characters and a time that is not in the data
- **WHEN** the checks reject it
- **THEN** the line has the codes `POINT_LENGTH` and `TIME_NOT_IN_DATA` and the lengths, and no word of the answer or the CV

#### Scenario: A right time next to a shortened employer

- **GIVEN** a job of 6 years 6 months at "The Copper Ladle Restaurant and Function Rooms"
- **WHEN** the checks reject "Worked as a sous chef for 6 years 6 months at The Copper Ladle."
- **THEN** the line has `timeMisses` with the cause `no-employer` and `employerStart: true`
