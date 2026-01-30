const pkg = require('@aws-sdk/client-mturk');
const { MTurkClient, GetAccountBalanceCommand, CreateHITCommand, GetHITCommand, ListAssignmentsForHITCommand, ApproveAssignmentCommand } = pkg;

if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
    throw new Error("AWS credentials not found. Please set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in your .env file.");
}

const mturkClient = new MTurkClient({
    region: "us-east-1",
    credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    },
    endpoint: "https://mturk-requester-sandbox.us-east-1.amazonaws.com"
});

async function getBalance() {
    try {
        const command = new GetAccountBalanceCommand({});
        const data = await mturkClient.send(command);
        return data.AvailableBalance;
    } catch (error) {
        console.error("Error getting MTurk balance:", error);
        throw error;
    }
}

async function approveAssignment(assignmentId, requesterFeedback = "") {
    try {
        const command = new ApproveAssignmentCommand({
            AssignmentId: assignmentId,
            RequesterFeedback: requesterFeedback,
            OverrideRejection: false
        });
        const data = await mturkClient.send(command);
        console.log(`Assignment ${assignmentId} approved.`);
        return data;
    } catch (error) {
        console.error(`Error approving assignment ${assignmentId}:`, error);
        throw error;
    }
}

async function createHit(question) {
    const escapedQuestion = question.replace(/&/g, '&amp;')
                                     .replace(/</g, '&lt;')
                                     .replace(/>/g, '&gt;')
                                     .replace(/"/g, '&quot;')
                                     .replace(/'/g, '&apos;');

    const questionForm = `
<QuestionForm xmlns="http://mechanicalturk.amazonaws.com/AWSMechanicalTurkDataSchemas/2005-10-01/QuestionForm.xsd">
  <Question>
    <QuestionIdentifier>question1</QuestionIdentifier>
    <DisplayName>Question</DisplayName>
    <IsRequired>true</IsRequired>
    <QuestionContent>
      <Text>${escapedQuestion}</Text>
    </QuestionContent>
    <AnswerSpecification>
      <FreeTextAnswer/>
    </AnswerSpecification>
  </Question>
</QuestionForm>
`;

    const hitParams = {
        MaxAssignments: 20,
        LifetimeInSeconds: 300, // 5 minutes for testing
        AssignmentDurationInSeconds: 60, // 1 minute for testing
        Reward: '0.01',
        Title: question,
        Description: question,
        Question: questionForm,
    };

    console.log("Creating HIT with params:", hitParams);

    try {
        const command = new CreateHITCommand(hitParams);
        const response = await mturkClient.send(command);
        return response.HIT.HITId;
    } catch (error) {
        console.error("Error creating HIT:", JSON.stringify(error, null, 2));
        throw error;
    }
}

async function createSurveyHit(title, surveyHtml) {
    const questionXml = `
<HTMLQuestion xmlns="http://mechanicalturk.amazonaws.com/AWSMechanicalTurkDataSchemas/2011-11-11/HTMLQuestion.xsd">
  <HTMLContent><![CDATA[
    <!DOCTYPE html>
    <html>
      <head>
        <meta http-equiv='Content-Type' content='text/html; charset=UTF-8'/>
        <script src='https://assets.crowd.aws/crowd-html-elements.js'></script>
      </head>
      <body>
        ${surveyHtml}
      </body>
    </html>
  ]]></HTMLContent>
  <FrameHeight>600</FrameHeight>
</HTMLQuestion>
`;

    const hitParams = {
        MaxAssignments: 20,
        LifetimeInSeconds: 300, // 5 minutes for testing
        AssignmentDurationInSeconds: 60, // 1 minute for testing
        Reward: '0.01',
        Title: title,
        Description: 'Please complete this survey.',
        Question: questionXml,
    };

    console.log("Creating Survey HIT with params:", hitParams);

    try {
        const command = new CreateHITCommand(hitParams);
        const response = await mturkClient.send(command);
        return response.HIT.HITId;
    } catch (error) {
        console.error("Error creating survey HIT:", JSON.stringify(error, null, 2));
        throw error;
    }
}

async function getHIT(hitId) {
    const command = new GetHITCommand({ HITId: hitId });
    return mturkClient.send(command);
}

async function listAssignmentsForHIT(hitId) {
    const command = new ListAssignmentsForHITCommand({ HITId: hitId });
    return mturkClient.send(command);
}

async function getAssignments(hitId) {
    const hit = await getHIT(hitId);
    const assignments = await listAssignmentsForHIT(hitId);
    return assignments.Assignments;
}

module.exports = {
    getBalance,
    createHit,
    createSurveyHit,
    getHIT,
    getAssignments,
    approveAssignment,
    listAssignmentsForHIT
};
